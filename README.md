# Lang WithU

在 VS Code 里用中文写 LaTeX。上栏写原文，下栏改英文，按 `Ctrl+S` 翻译改动并预览整篇论文。

![双语写作本与 PDF 预览](./.github/assets/writing-dark.png)

## 快速开始

1. 准备 VS Code 1.100+、[uv](https://docs.astral.sh/uv/)、Python 3.10+ 和 LaTeX 编译环境。安装 [Lang WithU](https://marketplace.visualstudio.com/items?itemName=x-withu.lang-withu) 和 [LaTeX Workshop](https://marketplace.visualstudio.com/items?itemName=James-Yu.latex-workshop)。使用 WSL 时装在 WSL 端。
2. 在命令面板执行 **Lang WithU: 新建论文工程**，或右击任意 `.tex` 文件，选择 **打开对应的写作本**。
3. 默认使用已登录的 Codex CLI。使用自定义 API 时，点击工具栏的 **Codex → 配置自定义 API**，选择协议，填写地址和密钥，再选择模型。

## 写作

首次打开 `main.tex` 会在同一目录创建 `main.lwu`，保留原有内容和 `\input` 引用。之后右击同一文件会打开已有的写作本。

导入时优先读取 `% !TeX root = ../paper.tex` 指定的主文件。`main.tex` 和独立文档默认编译自身。章节沿目录向上查找最近的 `main.tex`，找不到时使用自身。可在 **写作本设置** 中修改主文件相对路径。

| 操作 | 效果 |
| --- | --- |
| `Ctrl+S` | 翻译当前写作本的待译段落，导出同名 `.tex` 并更新 PDF |
| `Ctrl+Enter` | 重译当前段，覆盖该段手改译文 |
| 修改下栏 | 保留手改译文，直到修改原文、切换语言或主动重译 |
| 点击 **折叠译文** / **展开译文** | 一键隐藏或显示当前写作本的全部译文，折叠时仍可翻译和保存 |
| 点击 **PDF** | 直接用现有译文编译主文件 |
| 在 PDF 中按住 `Ctrl` 单击文字 | 默认跳到对应写作本的译文，折叠时跳到该段原文 |

macOS 使用 `Cmd`。自动保存只写入 `.lwu`。建议将 `.lwu` 和 `.tex` 一起纳入版本控制。[查看多文件示例](./examples/paper)

## 从 PDF 跳转

在 **写作本设置 → PDF 跳转到** 中选择 `.lwu` 或 `.tex`，点击 **应用** 即可切换。也可在 VS Code 设置中搜索 `langWithu.pdfSyncTarget`，默认值为 `lwu`。已有工作区设置时更新该工作区，否则更新用户设置。

使用 LaTeX Workshop 内置预览，并在编译时启用 [SyncTeX](https://github.com/James-Yu/LaTeX-Workshop/wiki/View#synctex)（`-synctex=1`）。例如点击来自 `sections/method.tex` 的正文会打开 `sections/method.lwu`。找不到对应写作本、无法匹配段落，或当前 Workshop 版本的反向定位接口不兼容时，沿用 TeX 跳转。

## LaTeX 补全

在原文或译文里输入 `\` 自动弹出候选列表，继续输入可筛选命令。用方向键选择，按 `Enter` 或 `Tab` 插入，`Esc` 关闭，`Ctrl+Space` 重新打开。

- 输入 `\fra`，选择 `\frac{}{}`，填写分子后按 `Tab` 跳到分母，再按一次跳出公式参数。
- 输入 `\begin{`，选择 `itemize`，自动插入配对的 `\end{itemize}`。
- 输入 `~\ref{` 从 `\label` 中选择标签，输入 `~\cite{` 从论文引用的 `.bib` 文件和 `\bibitem` 中选择文献。`~` 可省略。选择 `\ref{}` 或 `\cite{}` 命令后也会自动弹出候选。
- 输入 `\cite{smith24, ` 可继续选择其他文献。`\eqref`、`\cref`、`\citep` 和 `\citet` 等命令也支持补全。

命令候选来自 LaTeX Workshop，包含它已识别的宏包和自定义命令。补全服务不可用时，写作本提供一组内置常用命令。

标签和文献候选来自当前章节、主文件及其通过 `\input`、`\include` 或 `\subfile` 引入的章节。写作本会读取 `\bibliography` 和 `\addbibresource` 指定的文献库，也会读取已打开写作本的原文和译文，无需先保存或编译。

## TeX 检查

在运行扩展的环境中安装 ChkTeX。打开写作本或停止输入后（默认 500 毫秒）自动检查，无需保存。原文和译文按当前文件分别检查，支持跨单元格的公式和环境。试着输入 `See \ref{fig:demo}.`，悬停空格处的波浪线查看提示。点击顶部问题数或按 `F8` 跳到下一处，`Shift+F8` 返回上一处。

实时检查沿用 LaTeX Workshop 的 ChkTeX 路径、参数、检查延迟和项目 `.chktexrc`。若 `chktex` 未加入 `PATH`，可设置 `latex-workshop.linting.chktex.exec.path`。通过 `langWithu.lint.enabled` 开关写作本检查。

编译后，译文与同名 `.tex` 内容一致时，写作本还会显示该文件的 VS Code 诊断。修改译文后，重新编译可更新这些诊断。

## 翻译设置

- **模型与思考强度**　点击工具栏的模型名或旁边的思考强度按钮。Codex 默认 `low`，自定义 API 默认跟随服务。请选择模型支持的档位，下一次翻译生效。
- **提示词**　点击「提示词」补充术语和写作要求。每次翻译会向所选服务发送当前段原文、语言和提示词。API 密钥保存在 VS Code SecretStorage。
- **预览**　关闭 `langWithu.autoPreview` 可改为手动编译。

## 开发

使用 Node.js 22+，依次运行 `npm ci`、`npm test` 和 `npm run package` 生成 VSIX。推送正式版本标签 `vX.Y.Z` 会触发[发布工作流](./.github/workflows/release.yml)。
