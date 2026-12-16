# VPS 剩余价值计算器

根据续费价格、付款周期和剩余天数估算 VPS 的转让价值。

## 功能

- 按续费金额、付款周期、交易日和到期日计算剩余价值
- 支持 USD、EUR、GBP、JPY、HKD、TWD、SGD、AUD、CAD、CNY
- 使用 [Frankfurter v2](https://frankfurter.dev/) 获取最新汇率，不在本地缓存；网络中断或服务暂时不可用时自动重试
- 按日历日计算剩余天数，用原始汇率折算人民币，最后四舍五入到分；月付、季付、半年、年付、两年和三年分别按 30、90、180、365、730、1095 天计算
- 售出价格默认为剩余价值，输入售价后自动计算溢价或折价；清空售价恢复自动估值，输入 0 则表示零元转让
- 深色/浅色模式、响应式移动端布局
- 刷新页面恢复默认计算参数、复制 Markdown 结果、导出 PNG 卡片
- 纯静态页面，估值和图片生成均在浏览器内完成；汇率请求只包含币种对，不发送金额或日期

## 回归测试

安装 Python Playwright 和浏览器后，可离线运行测试。用例使用模拟汇率和项目自带的真实 PNG 导出库。

```bash
python -m pip install playwright
python -m playwright install chromium webkit
python tests/regression.py
BROWSER=webkit python tests/regression.py
```

## Docker 部署

```bash
docker run -d --name vps-calculator --restart unless-stopped \
  -p 20100:80 wangsc1/vps-calculator:latest
```

或使用 Docker Compose：

```bash
docker compose up -d
```

默认端口为 `20100`，可通过环境变量 `VPS_CALC_PORT` 修改。镜像支持 `linux/amd64` 和 `linux/arm64`。

本地构建：

```bash
docker build -t vps-calculator .
```

## 许可

本项目采用 Apache License 2.0 授权，详见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。本地打包的 [html-to-image 1.11.11](https://www.npmjs.com/package/html-to-image/v/1.11.11) 使用 [MIT 许可](./vendor/html-to-image.LICENSE)。
