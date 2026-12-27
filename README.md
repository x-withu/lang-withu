<p align="center">
  <img src="./.github/assets/logo.png" alt="Lang WithU Logo" width="84"/>
</p>

<h1 align="center">Lang WithU</h1>

<p align="center">
  <strong>在 VS Code 里用中文写 LaTeX，按一次 Ctrl+S 预览英文论文</strong>
</p>

<p align="center">
  <a href="https://code.visualstudio.com/">
    <img src="https://img.shields.io/badge/VS%20Code-1.100%2B-007ACC" alt="VS Code 1.100+"/>
  </a>
  <a href="https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop">
    <img src="https://img.shields.io/badge/LaTeX-Workshop-008080" alt="LaTeX Workshop"/>
  </a>
  <a href="https://www.python.org/">
    <img src="https://img.shields.io/badge/Python-3.10%2B-3776AB" alt="Python 3.10+"/>
  </a>
  <a href="https://docs.astral.sh/uv/">
    <img src="https://img.shields.io/badge/uv-managed-DE5FE9" alt="uv"/>
  </a>
</p>

<p align="center">
  ① 选模型　→　② 上栏写中文　→　③ 按 <kbd>Ctrl</kbd> + <kbd>S</kbd>　→　④ 下栏改译文，右侧看 PDF
</p>

![VS Code 实拍。左侧第三格的中文和公式已翻译成英文，右侧 PDF 同步显示方法章节](./.github/assets/writing-dark.png)

按一次 `Ctrl+S` 处理本章所有改动。只想翻译一段，点击那一格右上角的「翻译」或按 `Ctrl+Enter`。[查看浅色界面](./.github/assets/writing.png) · [选择翻译模型](#选择翻译模型)

## 软件特性

- **逐段翻译**　像写 Jupyter Notebook 一样，每格写一段。原文在上，译文在下，两栏都能直接编辑。
- **只翻译改动**　修改一段，保存时只翻译这一段。其他段落中手动润色过的英文会保留。
- **选择翻译模型**　使用本机 Codex 或自定义 API，在工具栏直接搜索和切换模型。
- **保留 LaTeX 结构**　自动检查常见公式、命令、引用和标签。发现差异时保留原译文，提示你检查对应单元格。
- **多文件写作**　每章生成独立的 `.tex` 文件。LaTeX Workshop 沿用工程的编译配置，在右侧更新整篇论文的 PDF。

## 快速开始

### 1. 安装插件

准备好 [VS Code](https://code.visualstudio.com/)、[uv](https://docs.astral.sh/uv/)、Python 3.10+ 和可编译 LaTeX 的环境。默认使用已登录的 [Codex CLI](https://developers.openai.com/codex/cli/)，也可以直接[配置自己的 API](#配置自定义-api)。

在扩展面板搜索 `@id:x-withu.lang-withu`，或从 [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=x-withu.lang-withu) 安装。使用 WSL 时，请在 WSL 端安装 Lang WithU 和 LaTeX Workshop。

```bash
code --install-extension James-Yu.latex-workshop
code --install-extension x-withu.lang-withu
```

<details>
<summary>从源码安装</summary>

准备好 Git 和 [Node.js 22+](https://nodejs.org/)，然后执行以下命令。

```bash
git clone https://github.com/x-withu/lang-withu.git
cd lang-withu
npm ci
npm run package -- --out lang-withu.vsix
code --install-extension ./lang-withu.vsix
```

</details>

<details>
<summary>也可以把这段话复制给你的 Agent</summary>

> 请在我使用的 VS Code 环境里安装 x-withu.lang-withu 和 James-Yu.latex-workshop，检查 uv、Python 3.10+ 和 LaTeX 编译工具。用 Lang WithU 创建示例论文，点 PDF 确认能编译整篇论文。如果 Codex CLI 已登录，沿用已有登录状态。否则提醒我在插件里配置翻译服务。

</details>

### 2. 试写一段

打开[示例工程](./examples/paper)。在 [method.lwu](./examples/paper/sections/method.lwu) 第三个单元格的上栏输入下面这段内容，按 `Ctrl+S`。

```tex
满足所有要求的候选项构成可行集 $F$。
\[F = \{c \in C \mid \forall r \in R,\; r(c) = 1\}.\]
```

| 保存前，在上栏输入中文和公式 | 按 `Ctrl+S` 后，在下栏校对译文 |
| :---: | :---: |
| ![原文已填写，状态为待翻译](./.github/assets/cell-before.png) | ![状态变为已翻译，下栏保留了原公式](./.github/assets/cell-after.png) |

试着把下栏第一句改成 `Candidates meeting all requirements form the feasible set $F$.`，再次保存。右侧 PDF 会采用你修改的英文，公式保持原样。

| 操作 | 效果 |
| --- | --- |
| `Ctrl+S` | 保存原文，翻译当前章节所有待翻译的单元格，导出 TeX 并更新 PDF |
| `Ctrl+Enter` 或点击「翻译」 | 只重新翻译当前格，替换该格已有译文，包括手改内容 |
| 直接修改下栏 | 沿用手改译文，直到原文或语言改变，或你主动重新翻译 |
| 点击「PDF」 | 用现有译文编译主文件，跳过翻译 |

在 macOS 上用 `Cmd` 代替 `Ctrl`。VS Code 定时自动保存只保存写作本。翻译时可以继续编辑，过期的翻译结果会自动丢弃。

### 3. 写自己的论文

- **新论文**　打开命令面板，执行 `Lang WithU: 新建论文工程`。
- **新增章节**　右击工程中的章节目录，选择 `Lang WithU: 新建章节`。创建后可将 `\input` 命令插入主文件，也可复制后自行选择插入位置。
- **已有英文章节**　右击章节的 `.tex` 文件，选择 `Lang WithU: 打开对应的写作本`。首次导入按空行分段，已有英文会填入上下两栏。逐段把上栏替换成中文即可。

以示例工程为例，[main.tex](./examples/paper/main.tex) 通过 `\input{sections/method}` 引用方法章节。

```text
paper/
├── main.tex
└── sections/
    ├── introduction.lwu
    ├── introduction.tex
    ├── method.lwu          # 写作本，保存每格的原文、译文和翻译状态
    └── method.tex          # 按单元格顺序拼接的英文 LaTeX
```

建议将 `.lwu` 和 `.tex` 一起纳入版本控制。平时在下栏修订英文。若同名 TeX 在外部被修改，插件会暂停覆盖并提示你处理。主文件另有名称时，可在章节设置里指定相对路径。

## 翻译设置

### 配置自定义 API

1. 点击工具栏的 **Codex** 或当前协议名，选择 **配置自定义 API**。也可以在命令面板执行 `Lang WithU: 配置自定义 API`。
2. 选择接口协议，填写 **Base URL** 和 **API Key**。例如，使用 DeepSeek 时，三种协议的 Base URL 都可以填 `https://api.deepseek.com`。
3. 点击 **获取并选择模型**，从服务返回的列表中搜索并选择模型。选定后自动保存并启用。

![配置页中的协议、Base URL、API Key 和本地加密提示](./.github/assets/api-config.png)

![DeepSeek 返回的模型列表](./.github/assets/api-models.png)

**API Key 由 [VS Code SecretStorage](https://code.visualstudio.com/api/references/vscode-api#SecretStorage) 加密保存在本地。** 查询模型和翻译时，插件使用密钥向你填写的服务地址进行身份验证。重新配置同一地址时，密钥框留空即可沿用已保存的密钥。免密服务也可留空。

### 选择翻译模型

点击服务名右侧的 **默认模型** 或当前模型名，搜索并选择模型。也可以在命令面板执行 `Lang WithU: 选择翻译模型`。

![工具栏中紧邻 Codex 的模型选择按钮](./.github/assets/model-toolbar.png)

![在模型列表中搜索，查看当前选择，或手动输入模型 ID](./.github/assets/model-search.png)

Codex 的选项来自本机 CLI，自定义 API 的选项来自服务的 `/models` 接口。服务未提供列表时，可手动输入模型 ID。两种服务分别记住上次的选择。

**切换模型会保留已有译文。** 同一次保存使用同一个模型。想用新模型重译某一段，点击该格的「翻译」。

### 切换接口协议

点击工具栏的 **Chat**、**Responses** 或 **Messages** 切换协议。以下以 DeepSeek 为例。

![在翻译服务菜单中切换 Chat Completions、Responses 和 Messages](./.github/assets/protocols.png)

| 工具栏 | 协议 | DeepSeek 请求路径 |
| --- | --- | --- |
| Chat | [OpenAI 兼容的 Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) | `/chat/completions` |
| Responses | [OpenAI Responses](https://api-docs.deepseek.com/guides/responses_api/) | `/responses` |
| Messages | [Anthropic Messages](https://api-docs.deepseek.com/guides/anthropic_api/) | `/anthropic/v1/messages` |

三种协议共用 `/models` 返回的模型列表。翻译只提取最终回答。遇到截断或拒答时保留原译文。

### 其他设置

| 设置 | 用法 |
| --- | --- |
| Codex CLI | 默认使用本机已登录的 Codex。可通过 `langWithu.codex.path` 和 `langWithu.codex.model` 指定程序路径和模型 |
| 自定义 API | 选择服务支持的协议，填写基础地址或完整接口地址。通过 `Lang WithU: 设置 API 密钥` 更新密钥 |
| 提示词 | 点击「提示词」补充研究方向、术语对照或写作要求 |
| 语言 | 默认为中文到学术英语。在章节设置里修改当前章的语言。新章节的默认值由 `langWithu.sourceLanguage` 和 `langWithu.targetLanguage` 控制 |
| 自动编译 | `langWithu.autoPreview` 默认开启。关闭后可点击「PDF」手动编译 |

每次翻译会把该格原文、语言和提示词交给所选服务。使用本机 Codex CLI 时，模型仍可能在云端运行。API 密钥按服务地址保存在 VS Code SecretStorage 中。

## 本地开发

安装依赖后运行 `npm test` 检查类型和单元测试，按 `F5` 打开调试窗口。运行 `npm run package` 生成 VSIX。

## 发布到 Marketplace

在已更新且工作区干净的 `main` 上运行以下命令，发布下一个补丁版本。发布次版本或主版本时将 `patch` 改成 `minor` 或 `major`。

```bash
tag=$(npm version patch) && git push --atomic origin main "$tag"
```

[发布工作流](https://github.com/x-withu/lang-withu/actions/workflows/release.yml) 只在新建 `vX.Y.Z` 正式标签时上传。它会运行测试，核对标签、版本、发布者和 VSIX 内容，再用 [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing) 上传已检查的安装包。普通提交和预发布标签均跳过发布。

在 Actions 页面从 `main` 手动运行该工作流可以检查打包和授权，商店版本保持不变。若标签发布因授权问题失败，修正授权后在原任务中选择 **Re-run failed jobs**。
