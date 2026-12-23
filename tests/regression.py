"""Offline browser regression tests. Run with `python tests/regression.py`."""
import os
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = 'http://calculator.test/'
YEAR = 'tradeDate=2026-12-01&dueDate=2027-12-01'


class Calculator(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.addClassCleanup(cls.pw.stop)
        engine = getattr(cls.pw, os.getenv('BROWSER', 'chromium'))
        cls.browser = engine.launch(executable_path=os.getenv('BROWSER_PATH'))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.p = self.browser.new_page(timezone_id='America/New_York')
        self.addCleanup(self.p.close)
        self.loc = self.p.locator
        self.errors, self.calls = [], []
        self.p.on('pageerror', lambda e: self.errors.append(str(e)))
        self.p.route('**/*', self.serve)
        self.p.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: async text => {window.copied = text}}});""")

    def serve(self, route):
        url = urlsplit(route.request.url)
        if url.scheme in ('blob', 'data'):  # WebKit also routes generated image URLs.
            return route.continue_()
        if url.hostname == 'calculator.test':
            return route.fulfill(path=ROOT / (url.path.lstrip('/') or 'index.html'))
        if url.hostname != 'api.frankfurter.dev':
            self.errors.append(url.hostname)
            return route.abort()
        code = url.path.split('/')[-2]
        self.calls.append(url.path)
        if code == 'HKD':
            return route.fulfill(status=404, json={})
        if code == 'USD' and self.calls.count(url.path) == 1:
            return route.fulfill(status=503, json={})
        rates = {'JPY': 0.041339, 'TWD': 0.20207, 'USD': 7.245}
        route.fulfill(json={'base': code, 'quote': 'CNY', 'rate': rates[code]})

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def copy(self):
        self.p.click('#copyDetails')
        return self.p.evaluate('window.copied')

    def test_theme_cycle_and_reset(self):
        self.p.set_viewport_size({'width': 390, 'height': 844})
        self.p.goto(URL + '?price=120&currency=CNY&tradeDate=2026-12-01&dueDate=2026-12-16')
        for x, mode in [(16, 'light'), (89, 'dark'), (55, 'system')]:
            self.p.click('#themeButton', position={'x': x, 'y': 17})
            expect(self.loc('html')).to_have_attribute('data-theme-mode', mode)
        self.p.click('[data-days="30"]')
        expect(self.loc('[data-days="30"]')).to_have_attribute('aria-pressed', 'true')
        expect(self.loc('#remainingPercent')).to_have_text('50%')
        expect(self.loc('#remainingCny')).to_have_text('60.00')
        self.p.click('#reset')
        expect(self.loc('#currency')).to_have_value('USD')
        expect(self.loc('#price')).to_have_value('')
        expect(self.loc('[data-days="365"]')).to_have_attribute('aria-pressed', 'true')
        self.assertEqual(self.p.url, URL)

    def test_calendar_and_rounding(self):
        self.p.goto(URL + '?currency=CNY&price=30.15&cycle=30&tradeDate=2026-11-01&dueDate=2026-11-02')
        expect(self.loc('#daysRemaining')).to_have_text('1')
        expect(self.loc('#remainingCny')).to_have_text('1.01')
        expect(self.loc('#salePrice')).to_have_value('1.01')
        self.p.fill('#salePrice', '1.01')
        expect(self.loc('#premium')).to_have_value('0.00')
        expect(self.loc('#exportDealBadge')).to_have_attribute('data-state', 'par')
        self.assertEqual(self.calls, [])

    def test_rates(self):
        self.p.goto(URL + '?currency=JPY&price=100000&' + YEAR)
        expect(self.loc('#remainingCny')).to_have_text('4,133.90')
        self.assertIn('0.041339 CNY', self.copy())
        self.p.select_option('#currency', 'TWD')
        expect(self.loc('#salePrice')).to_have_value('20207.00')
        self.assertEqual(self.calls, ['/v2/rate/JPY/CNY', '/v2/rate/TWD/CNY'])

    def test_retry_and_permanent_failure(self):
        self.p.goto(URL + '?currency=USD&price=100&' + YEAR)
        expect(self.loc('#salePrice')).to_have_value('724.50', timeout=6000)
        self.assertEqual(len(self.calls), 2)
        self.p.select_option('#currency', 'HKD')
        expect(self.loc('#currencyRate')).to_contain_text('暂无汇率')
        expect(self.loc('#exportImage')).to_be_disabled()
        expect(self.loc('#premium')).to_have_value('')
        self.p.evaluate("window.dispatchEvent(new Event('online'))")
        self.p.wait_for_timeout(2200)  # Just beyond the first retry interval.
        self.assertEqual(self.calls.count('/v2/rate/HKD/CNY'), 1)

    def test_currency_switch_cancels_retry(self):
        self.p.goto(URL + '?currency=USD&price=100&' + YEAR)
        expect(self.loc('#currencyRate')).to_have_attribute('title', '汇率获取失败，正在自动重试')
        self.p.select_option('#currency', 'CNY')
        self.p.wait_for_timeout(2200)
        expect(self.loc('#salePrice')).to_have_value('100.00')
        self.assertEqual(len(self.calls), 1)

    def test_sale_and_negative_input(self):
        self.p.goto(URL + '?currency=CNY&price=365&premium=-15&' + YEAR)
        expect(self.loc('#salePrice')).to_have_value('350.00')
        self.p.fill('#salePrice', '0')
        self.assertIn('售出价格：¥0.00', self.copy())
        self.p.fill('#salePrice', '400')
        self.p.fill('#salePrice', '')
        self.loc('#salePrice').blur()
        expect(self.loc('#salePrice')).to_have_value('365.00')
        expect(self.loc('#exportSale')).to_have_text('365.00')
        self.assertIn('售出价格：¥365.00', self.copy())
        self.p.fill('#price', '-50')
        expect(self.loc('#exportRenewalAmount')).to_have_text('0.00 CNY')
        self.assertIn('续费价格：0.00 CNY', self.copy())

    def test_clipboard_failure(self):
        self.p.goto(URL + '?currency=CNY')
        self.p.evaluate('''() => {
            navigator.clipboard.writeText = async () => { throw Error('denied') };
            document.execCommand = () => false;
        }''')
        self.p.click('#copyDetails')
        expect(self.loc('#toast')).to_contain_text('复制失败')
        expect(self.loc('textarea')).to_have_count(0)

    def test_export_layout(self):
        self.p.goto(URL + '?currency=CNY&price=2000&salePrice=620.25&' + YEAR)
        # Inspect the real capture layout, then let the bundled library render the PNG.
        self.p.evaluate('''() => {
            const png = htmlToImage.toPng;
            htmlToImage.toPng = (node, options) => {
                const value = node.querySelector('#exportPremium');
                const badge = node.querySelector('#exportDealBadge');
                const r = value.getBoundingClientRect(), b = badge.getBoundingClientRect();
                window.capture = [value.innerText, value.clientWidth > 0,
                    value.scrollWidth <= value.clientWidth, r.right <= b.left + 1 || r.bottom <= b.top || b.bottom <= r.top];
                return png(node, options);
            };
        }''')
        for width in (320, 390, 901, 1280):
            self.p.set_viewport_size({'width': width, 'height': 844})
            self.p.click('#exportImage')
            self.p.wait_for_function("document.querySelector('#generatedImage').style.display === 'block'")
            self.loc('#generatedImage').evaluate('img => img.decode()')
            self.assertEqual(self.p.evaluate('window.capture'), ['-1379.75', True, True, True])
            self.assertEqual(self.loc('#generatedImage').evaluate(
                'async img => (await (await fetch(img.src)).blob()).type'), 'image/png')
            self.p.click('#closeDialog')

    def test_export_library_not_required_for_calculation(self):
        self.p.route('**/vendor/*', lambda route: route.abort())
        self.p.goto(URL + '?currency=CNY&price=365&' + YEAR)
        self.assertIn('售出价格：¥365.00', self.copy())
        self.p.click('#exportImage')
        expect(self.loc('#toast')).to_contain_text('图片模块加载失败')


if __name__ == '__main__':
    unittest.main(verbosity=2)
