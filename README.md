# ClassViva 作业助手 (ClassViva / Moodle-WeBWorK Math Assistant)

![Edge & Chrome](https://img.shields.io/badge/Edge%20%2F%20Chrome-Manifest%20V3-2563eb)
![Version](https://img.shields.io/badge/version-2.5.1-7c3aed)
![License](https://img.shields.io/badge/license-MIT-15803d)

面向 **ClassViva / Moodle + WeBWorK** 在线数学作业平台的浏览器侧边栏扩展（**完美支持 Windows 自带的 Microsoft Edge 免翻墙安装**，也兼容 Chrome），自动将网页里的 MathJax / KaTeX 数学公式还原为标准 LaTeX，接入国内直连大模型辅助推导、化简约分、清洗为英文半角 WeBWorK 语法并自动填入网页控件。

> **强烈建议导入国内直连 AI API（智谱 0 元免费 / DeepSeek 5 元够用一学期）**  
> 无需翻墙、无需海外信用卡，1 分钟配好 Key 即可直接开启「一键解完本页并提交」与「顺着章节自动答题」；同时也保留 0 配置的「免 API 复制粘贴」兜底模式。

---

## 安装教程（推荐国内大学首选的 Microsoft Edge，全程免翻墙）

### 一、Microsoft Edge 浏览器安装步骤（保姆级）

> Windows 电脑自带 Edge，不用梯子、不用装 Chrome，按下面 6 步 30 秒装完：

1. **下载安装包**  
   打开本仓库右侧的 **[Releases](https://github.com/sleepypeople666/classviva-helper/releases/latest)**，下载最新的 `classviva-helper-v2.5.1.zip`。
2. **解压到固定文件夹（非常重要！）**  
   右键压缩包 → **全部解压缩**，放到一个以后**不会删掉或移动**的位置（例如 `D:\classviva-helper\`）。  
   *注意：不要解压在桌面后又顺手删掉，否则下次重启 Edge 插件会失效！*
3. **打开 Edge 扩展管理页**  
   在 Edge 地址栏直接输入并回车：
   ```text
   edge://extensions/
   ```
   （也可以点 Edge 右上角 `···` → **扩展** → **管理扩展**）
4. **开启「开发人员模式」**  
   在页面**左侧栏（左下角附近）**找到 **「开发人员模式」** 开关，把它打开变成蓝色。
5. **加载插件文件夹**  
   点击页面上方出现的 **「加载解压缩的扩展」** 按钮，选中第 2 步解压出来的 **`classviva-helper`** 文件夹（点进去能看到 `manifest.json` 文件的那一层，不要选错外层套娃目录）。
6. **把插件固定到工具栏（方便随时点开）**  
   点 Edge 右上角的 **拼图图标 🧩（扩展）** → 找到 **ClassViva 作业助手** → 点它右边带斜杠的 **眼睛图标** 取消隐藏，工具栏上就会常驻蓝底 **Σ** 图标。  
   以后打开 ClassViva 作业页面，点一下 **Σ** 图标，右侧就会滑出作业助手侧边栏！

---

### 二、Chrome 浏览器安装步骤

1. 同上下载最新的 `classviva-helper-v2.5.1.zip` 并解压到固定文件夹。
2. 地址栏输入 `chrome://extensions/` 回车，打开**右上角**的 **「开发者模式」**。
3. 点击左上角 **「加载已解压的扩展程序」**，选中包含 `manifest.json` 的 `classviva-helper` 文件夹即可。

---

### 三、日后如何无损更新到新版本？（不会丢 API Key！）

从 `v2.5.1` 起，插件内置了 **自动检测 GitHub 新版本提醒**：
- 每次打开侧边栏时会自动检查最新 Release（每 6 小时最多查一次，连不上 GitHub 时完全静默，不影响正常做题）；
- 发现新版时顶部会弹出提示条 **「发现新版本 vX.X.X」**，点击 **「去下载 ↗」** 即可。

**无损升级 3 步（15 秒搞定）：**
1. 下载新版 ZIP，**直接解压并覆盖**你电脑里原来的 `classviva-helper` 文件夹；
2. 打开 `edge://extensions/`（Chrome 为 `chrome://extensions/`），找到 **ClassViva 作业助手**，点击卡片上的 **「重新加载」**（**千万不要点「删除/移除」再重装！**）；
3. 关掉旧侧边栏再重新点工具栏 **Σ** 图标打开，确认标题版本号已更新即可。

> **为什么不能点「删除」？** 直接覆盖文件夹点「重新加载」会完整保留你存在浏览器里的 API Key 和所有设置；如果点「删除」再重新加载，旧 Key 会被浏览器清空，需要重新粘贴一次。

---

## 核心功能

- **全题型识别与回填**
  - 支持文本填空（`INPUT_k`）、方程空（`help (equations)` 自动保留/补齐 `y = ...` 完整方程并规范 `y(x) =`）、下拉菜单（自动将「请选择 / ?」视为空白项并智能匹配中文选项）、单选圆点（`CHOICE_k`）、多选框（`MULTI_k`）以及函数/几何图像（`<img>` / `<canvas>` / `<svg>`）。
- **高精度数学推理与 WeBWorK 语法清洗**
  - 提示词强制要求先逐步推导、彻底化简约分并做反向验算，最后输出结构化 JSON；
  - 内置语法清洗器自动修复 `\frac`、`\sqrt`、隐式乘法（`2x → 2*x`）、三角幂次（`sin^2 x → sin(x)^2`）、负指数括号、中文全角标点与 `+C` 规则。
- **双模式工作流（单套一键 + 跨章队列）**
  - **一键解完本页并提交**：解完当前页并逐空校验填入后，自动点击「保存答题」→「全部提交并结束」及确认弹窗，完成后立即停止（可取消勾选「解完自动提交」只填不交）。
  - **顺着章节自动答题**：自动读取全课程章节清单（兼容 Moodle 按章分页与「跳转至 / 下一活动」导航），严格按有限状态机逐套推进：  
    `进入试答 → DOM 稳定等待 → 求解填框 → 100% 全满门禁 → 保存并交卷 → 读取得分 & 倒计时 → 自动点击「结束回顾」→ 自动接续下一套 / 下一章`
  - **防白卷与 0 分熔断保护**：缺空直接拦截不交卷；成绩页触发 **0 分熔断（默认开启）** 或 **<60% 低分熔断（可选）** 时立刻暂停整章队列并报警。
- **自动检查新版本提醒 + 纯本地隐私安全**
  - 纯前端 Manifest V3 扩展，无任何第三方中转服务器；你的 API Key 仅保存在本机浏览器的 `chrome.storage.local` 中，请求直接发往你选择的官方 API 地址。

---

## 国内直连 API 配置（插件内也自带图文教程）

打开插件侧边栏 → 切到 **「API教程」** 或 **「AI设置」**，任选一个国内免翻墙官方平台：

| 平台 | 推荐模型 | 费用 | 官网入口 |
| :--- | :--- | :--- | :--- |
| **智谱 BigModel**（0 元首选） | `glm-z1-flash`（推理）+ `glm-4v-flash`（看图） | 0 元免费 | https://open.bigmodel.cn |
| **DeepSeek 官方**（高数天花板） | `deepseek-reasoner` / `deepseek-chat` | 微信/支付宝充 5 元够做数千题 | https://platform.deepseek.com |
| **硅基流动 SiliconFlow** | `deepseek-ai/DeepSeek-R1` + `Qwen2.5-VL-72B` | 新注册送免费额度，支持支付宝 | https://www.siliconflow.cn |
| **阿里云百炼** | `qwen-max` + `qwen-vl-max` | 支付宝扫码登录，送百万 Token | https://bailian.console.aliyun.com |

> 填完 API Key 后点击 **「测试连接」**，提示连接成功再点 **「保存设置」** 即可使用。

---

## 项目结构

```text
classviva-helper/
├── manifest.json              # Manifest V3 扩展配置（Edge / Chrome 通用）
├── background/
│   └── service-worker.js      # 侧边栏唤醒、单题求解与跨域图片抓取
├── content/
│   ├── content.js             # 题面/公式/图片提取、自动填框、章节扫描与页面交互
│   └── content.css            # 页内按钮与填框高亮样式
├── lib/
│   ├── ai-client.js           # 国内 OpenAI 兼容接口客户端与并发调度
│   ├── mathml-to-latex.js     # MathML → LaTeX 转换器
│   ├── prompt-utils.js        # 数学 CoT 提示词、指纹校验与 JSON 解析器
│   ├── update-checker.js      # GitHub Releases 新版本静默检测模块
│   └── webwork-sanitizer.js   # WeBWorK 语法清洗与方程 y= 兜底修正
├── sidepanel/
│   ├── sidepanel.html         # 侧边栏主界面（自动做题 / 免API粘贴 / AI设置 / API教程）
│   ├── sidepanel.css          # 侧边栏样式
│   └── sidepanel.js           # 交互逻辑与严格状态机章节队列引擎
├── icons/                     # 16 / 48 / 128 px PNG 图标
└── tests/
    └── verify.mjs             # Node.js 自动化校验脚本（运行：node tests/verify.mjs）
```

---

## 常见问题排查

- **Edge 找不到「开发人员模式」**：在 `edge://extensions/` 页面的**最左侧栏（不是右上角）**；如果窗口较窄被折叠了，点左上角 `≡` 展开左侧栏就能看到。
- **HTTP 401 (`invalid api key`)**：检查预设厂商是否选对，或是否误复制了控制台里带星号 `****` 的脱敏 Key（新建后需在弹窗关闭前一次性完整复制）。
- **HTTP 429 (`Too Many Requests`)**：免费接口触发限流，在「AI设置」里把并发题数调成 `1` 或 `2` 即可。
- **更新插件后没生效**：在 `edge://extensions/` 或 `chrome://extensions/` 点击「重新加载」确认版本号已变化，然后**关掉旧侧边栏重开**并按 `F5` 刷新 ClassViva 网页。

---

## 免责声明

本项目仅供学习交流、公式提取、解题思路核对与浏览器自动化技术研究使用，**不鼓励、不支持任何违反学术诚信或学校规定的行为**。使用前请遵守所在学校及课程平台的使用条款，因不当使用产生的后果由使用者自行承担。

## License

[MIT](./LICENSE)
