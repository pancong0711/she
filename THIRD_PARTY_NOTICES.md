# Third-Party Notices

SHE 本身使用 MIT License，见 [LICENSE](LICENSE)。

本文件记录 SHE 直接依赖、随项目安装的 npm 包，以及 sandbox recipe 会安装的第三方 Agent/服务。目的是：

- 尊重上游作者和维护者；
- 明确 SHE 不声称拥有或官方代表这些第三方项目；
- 为发布、镜像构建和再分发提供可追溯的许可证与来源清单。

> 本文件由 `scripts/generate-third-party-notices.mjs` 基于本地 `package.json`、`pnpm-lock.yaml` 和已安装包元数据生成。
> 生成日期：2026-12-03。
> 作者字段优先使用包元数据中的 `author` / `maintainers`；两者都缺失时回退到源码仓库 owner，并明确标注。
> 这是工程归因清单，不构成法律意见。发布前仍应对许可证义务做最终法务确认。

## 1. SHE 直接外部依赖

| SHE workspace | Package | 声明版本 | 解析版本 | License | 作者/维护者 | 源码仓库 |
| --- | --- | --- | --- | --- | --- | --- |
| @she/feishu-gateway | @larksuiteoapi/node-sdk | 1.73.0 | 1.73.0 | MIT | mazhe.nerd | https://github.com/larksuite/node-sdk |
| she | @types/node | ^22.20.0 | 22.20.5 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @she/pwa | @vitejs/plugin-vue | ^6.0.11 | 6.0.11 | MIT | Evan You | https://github.com/vitejs/vite-plugin-vue |
| she | esbuild | ^0.28.2 | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| she | typescript | ^5.9.0 | 5.9.2 | Apache-2.0 | Microsoft Corp. | https://github.com/microsoft/TypeScript |
| @she/pwa | vite | ^8.3.8 | 8.3.8 | MIT | Evan You | https://github.com/vitejs/vite |
| she | vitest | ^4.1.0 | 4.1.12 | MIT | Anthony Fu | https://github.com/vitest-dev/vitest |
| @she/pwa | vue | ^3.5.46 | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @she/pwa | vue-tsc | ^3.3.14 | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| @she/broker | yaml | 2.8.1 | 2.8.1 | ISC | Eemeli Aro | https://github.com/eemeli/yaml |

## 2. Sandbox recipe 安装的第三方 Agent / 服务

这些包默认不进入 SHE 主进程依赖树，但会在用户创建 sandbox 或构建 agent 镜像时安装。对应镜像的再分发必须保留其许可证与版权声明。

| Package | 固定版本 | License | 作者/维护者 | 源码仓库 | 用途 |
| --- | --- | --- | --- | --- | --- |
| @opencode/cli | 2.4.2 | MIT | thdxr / OpenCode contributors | https://github.com/anomalyco/opencode | 可选 OpenCode sandbox recipe |
| @deepseek-ai/dsh | 0.2.2-rc.5 | MIT | DeepSeek AI；npm maintainers: imccyu、tianyicui-deepseek | https://github.com/deepseek-ai/deepseek-harness | dsh command / dsh-web recipe |
| pnpm | 11.22.0 | MIT | zkochan、pnpm contributors | https://github.com/pnpm/pnpm | dsh-web recipe 安装 dsh-web-service 时使用 |
| dsh-web-service | 0.8.1 | BSD-3-Clause | toddpan（潘祖继） | https://github.com/toddpan/dsh-webapi | dsh-web recipe 的 HTTP/SSE 服务；社区插件 |
| hermes-agent | 0.23.4 | MIT | wyrtensi | https://github.com/wyrtensi/hermes-agent-npm | 可选 Hermes sandbox recipe |
| @mariozechner/pi-coding-agent | 0.73.1 | MIT | Mario Zechner 等 Pi contributors | https://github.com/badlogic/pi-mono | 可选 Pi sandbox recipe |
| @moonshot-ai/kimi-code | 2.8.1 | MIT | Moonshot AI；npm maintainers: chante、yangruizeng、bigeagle | https://github.com/MoonshotAI/kimi-code | 可选 Kimi Code sandbox recipe |
| @qwen-code/qwen-code | 0.29.1 | Apache-2.0 | QwenLM / Qwen Code maintainers | https://github.com/QwenLM/qwen-code | 可选 Qwen Code sandbox recipe；npm 包元数据未声明 license，以仓库为准 |
| zcode-acp-server | 0.98.0 | Apache-2.0 | william0wang / ZCode ACP Server Contributors | https://github.com/william0wang/zcode-acp | 可选 ZCode ACP bridge recipe |

## 3. 传递依赖归因清单

以下为当前 lockfile / 本地安装树中的传递依赖快照（不含 `@she/*` workspace 包）。开发依赖也列在表中，因为构建和发布的二进制/前端产物可能包含它们。

| Package | Version | License | 作者/维护者 | 源码仓库 |
| --- | --- | --- | --- | --- |
| @babel/helper-string-parser | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/helper-validator-identifier | 7.29.7 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/parser | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/types | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @esbuild/linux-x64 | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | Justin Ridgewell | https://github.com/jridgewell/sourcemaps |
| @larksuiteoapi/node-sdk | 1.73.0 | MIT | mazhe.nerd | https://github.com/larksuite/node-sdk |
| @oxc-project/types | 0.156.0 | MIT | Boshen and oxc contributors | https://github.com/oxc-project/oxc |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | Daniel Wirtz | https://github.com/dcodeIO/protobuf.js |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause | Daniel Wirtz | https://github.com/protobufjs/protobuf.js |
| @rolldown/binding-linux-x64-gnu | 1.2.19 | MIT | rolldown/rolldown（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/rolldown |
| @rolldown/pluginutils | 1.1.1 | MIT | rolldown/plugins（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/plugins |
| @standard-schema/spec | 1.1.0 | MIT | Colin McDonnell | https://github.com/standard-schema/standard-schema |
| @types/chai | 5.2.3 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/deep-eql | 4.0.2 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/estree | 1.0.10 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/node | 22.20.5 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @vitejs/plugin-vue | 6.0.11 | MIT | Evan You | https://github.com/vitejs/vite-plugin-vue |
| @vitest/expect | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/mocker | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/pretty-format | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/runner | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/snapshot | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/spy | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/utils | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @volar/language-core | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/language-service | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/source-map | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/typescript | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @vue/compiler-core | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-dom | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-sfc | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-ssr | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/language-core | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| @vue/reactivity | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/runtime-core | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/runtime-dom | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/server-renderer | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/shared | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| agent-base | 6.0.0 | MIT | Nathan Rajlich | https://github.com/TooTallNate/node-agent-base |
| alien-signals | 3.2.1 | MIT | stackblitz/alien-signals（仓库 owner；包元数据未声明作者） | https://github.com/stackblitz/alien-signals |
| assertion-error | 2.0.1 | MIT | Jake Luer | https://github.com/git@github.com:chaijs/assertion-error |
| asynckit | 0.4.0 | MIT | Alex Indigo | https://github.com/alexindigo/asynckit |
| axios | 1.21.1 | MIT | Matt Zabriskie | https://github.com/axios/axios |
| call-bind-apply-helpers | 1.0.2 | MIT | Jordan Harband | https://github.com/ljharb/call-bind-apply-helpers |
| call-bound | 1.0.4 | MIT | Jordan Harband | https://github.com/ljharb/call-bound |
| chai | 6.3.0 | MIT | Jake Luer | https://github.com/chaijs/chai |
| combined-stream | 1.0.8 | MIT | Felix Geisendörfer | https://github.com/felixge/node-combined-stream |
| convert-source-map | 2.0.0 | MIT | Thorsten Lorenz | https://github.com/thlorenz/convert-source-map |
| csstype | 3.2.4 | MIT | Fredrik Nicol | https://github.com/frenic/csstype |
| debug | 4.4.3 | MIT | Josh Junon | https://github.com/debug-js/debug |
| delayed-stream | 1.0.0 | MIT | Felix Geisendörfer | https://github.com/felixge/node-delayed-stream |
| detect-libc | 2.1.2 | Apache-2.0 | Lovell Fuller | https://github.com/lovell/detect-libc |
| dunder-proto | 1.0.1 | MIT | Jordan Harband | https://github.com/es-shims/dunder-proto |
| entities | 7.0.1 | BSD-2-Clause | Felix Boehm | https://github.com/fb55/entities |
| es-define-property | 1.0.1 | MIT | Jordan Harband | https://github.com/ljharb/es-define-property |
| es-errors | 1.3.0 | MIT | Jordan Harband | https://github.com/ljharb/es-errors |
| es-module-lexer | 2.3.2 | MIT | Guy Bedford | https://github.com/guybedford/es-module-lexer |
| es-object-atoms | 1.1.2 | MIT | Jordan Harband | https://github.com/ljharb/es-object-atoms |
| es-set-tostringtag | 2.1.0 | MIT | Jordan Harband | https://github.com/es-shims/es-set-tostringtag |
| esbuild | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| estree-walker | 2.0.2 | MIT | Rich Harris | https://github.com/Rich-Harris/estree-walker |
| estree-walker | 3.0.3 | MIT | Rich Harris | https://github.com/Rich-Harris/estree-walker |
| expect-type | 1.4.0 | Apache-2.0 | mmkal/expect-type（仓库 owner；包元数据未声明作者） | https://github.com/mmkal/expect-type |
| fdir | 6.5.0 | MIT | thecodrr | https://github.com/thecodrr/fdir |
| follow-redirects | 1.16.3 | MIT | Ruben Verborgh | ssh://git@github.com/follow-redirects/follow-redirects |
| form-data | 4.0.6 | MIT | Felix Geisendörfer | https://github.com/form-data/form-data |
| function-bind | 1.1.2 | MIT | Raynos | https://github.com/Raynos/function-bind |
| get-intrinsic | 1.3.0 | MIT | Jordan Harband | https://github.com/ljharb/get-intrinsic |
| get-proto | 1.0.1 | MIT | Jordan Harband | https://github.com/ljharb/get-proto |
| gopd | 1.2.0 | MIT | Jordan Harband | https://github.com/ljharb/gopd |
| has-symbols | 1.1.0 | MIT | Jordan Harband | https://github.com/inspect-js/has-symbols |
| has-tostringtag | 1.0.2 | MIT | Jordan Harband | https://github.com/inspect-js/has-tostringtag |
| hasown | 2.0.4 | MIT | Jordan Harband | https://github.com/inspect-js/hasOwn |
| https-proxy-agent | 5.0.1 | MIT | Nathan Rajlich | https://github.com/TooTallNate/node-https-proxy-agent |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | parcel-bundler/lightningcss（仓库 owner；包元数据未声明作者） | https://github.com/parcel-bundler/lightningcss |
| lightningcss | 1.33.0 | MPL-2.0 | parcel-bundler/lightningcss（仓库 owner；包元数据未声明作者） | https://github.com/parcel-bundler/lightningcss |
| lodash.identity | 3.0.0 | MIT | John-David Dalton | https://github.com/lodash/lodash |
| lodash.merge | 4.6.2 | MIT | John-David Dalton | https://github.com/lodash/lodash |
| lodash.pickby | 4.6.0 | MIT | John-David Dalton | https://github.com/lodash/lodash |
| long | 5.3.2 | Apache-2.0 | Daniel Wirtz | https://github.com/dcodeIO/long.js |
| magic-string | 0.30.21 | MIT | Rich Harris | https://github.com/Rich-Harris/magic-string |
| math-intrinsics | 1.1.0 | MIT | Jordan Harband | https://github.com/es-shims/math-intrinsics |
| mime-db | 1.52.0 | MIT | jshttp/mime-db（仓库 owner；包元数据未声明作者） | https://github.com/jshttp/mime-db |
| mime-types | 2.1.35 | MIT | jshttp/mime-types（仓库 owner；包元数据未声明作者） | https://github.com/jshttp/mime-types |
| ms | 2.1.3 | MIT | vercel/ms（仓库 owner；包元数据未声明作者） | https://github.com/vercel/ms |
| muggle-string | 0.4.1 | MIT | johnsoncodehk/muggle-string（仓库 owner；包元数据未声明作者） | https://github.com/johnsoncodehk/muggle-string |
| nanoid | 3.3.20 | MIT | Andrey Sitnik | https://github.com/ai/nanoid |
| object-inspect | 1.14.0 | MIT | James Halliday | ssh://github.com/inspect-js/object-inspect |
| obug | 2.2.1 | MIT | Kevin Deng | https://github.com/sxzz/obug |
| path-browserify | 1.0.1 | MIT | James Halliday | https://github.com/browserify/path-browserify |
| pathe | 2.0.3 | MIT | unjs/pathe（仓库 owner；包元数据未声明作者） | https://github.com/unjs/pathe |
| picocolors | 1.1.1 | ISC | Alexey Raspopov | https://github.com/alexeyraspopov/picocolors |
| picomatch | 4.0.7 | MIT | Jon Schlinkert | https://github.com/micromatch/picomatch |
| postcss | 8.5.33 | MIT | Andrey Sitnik | https://github.com/postcss/postcss |
| protobufjs | 7.6.6 | BSD-3-Clause | Daniel Wirtz | https://github.com/protobufjs/protobuf.js |
| proxy-from-env | 2.1.0 | MIT | Rob Wu | https://github.com/Rob--W/proxy-from-env |
| qs | 6.17.1 | BSD-3-Clause | ljharb/qs（仓库 owner；包元数据未声明作者） | https://github.com/ljharb/qs |
| rolldown | 1.2.19 | MIT | rolldown/rolldown（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/rolldown |
| side-channel-list | 1.0.1 | MIT | Jordan Harband | https://github.com/ljharb/side-channel-list |
| side-channel-map | 1.0.1 | MIT | Jordan Harband | https://github.com/ljharb/side-channel-map |
| side-channel-weakmap | 1.0.2 | MIT | Jordan Harband | https://github.com/ljharb/side-channel-weakmap |
| side-channel | 1.1.1 | MIT | Jordan Harband | https://github.com/ljharb/side-channel |
| siginfo | 2.0.0 | ISC | Emil Bay | https://github.com/emilbayes/siginfo |
| source-map-js | 1.2.4 | BSD-3-Clause | Valentin 7rulnik Semirulnik | https://github.com/7rulnik/source-map-js |
| stackback | 0.0.2 | MIT | Roman Shtylman | https://github.com/shtylman/node-stackback |
| std-env | 4.3.0 | MIT | unjs/std-env（仓库 owner；包元数据未声明作者） | https://github.com/unjs/std-env |
| tinybench | 2.9.0 | MIT | tinylibs/tinybench（仓库 owner；包元数据未声明作者） | https://github.com/tinylibs/tinybench |
| tinyexec | 1.3.1 | MIT | James Garbutt | https://github.com/tinylibs/tinyexec |
| tinyglobby | 0.2.17 | MIT | Superchupu | https://github.com/SuperchupuDev/tinyglobby |
| tinyrainbow | 3.2.0 | MIT | tinylibs/tinyrainbow（仓库 owner；包元数据未声明作者） | https://github.com/tinylibs/tinyrainbow |
| typescript | 5.9.2 | Apache-2.0 | Microsoft Corp. | https://github.com/microsoft/TypeScript |
| undici-types | 6.21.0 | MIT | nodejs/undici（仓库 owner；包元数据未声明作者） | https://github.com/nodejs/undici |
| vite | 8.3.8 | MIT | Evan You | https://github.com/vitejs/vite |
| vitest | 4.1.12 | MIT | Anthony Fu | https://github.com/vitest-dev/vitest |
| vscode-jsonrpc | 10.0.1 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-protocol | 3.18.6 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-textdocument | 1.0.16 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-types | 3.18.6 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-uri | 3.2.0 | MIT | Microsoft | https://github.com/microsoft/vscode-uri |
| vue-tsc | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| vue | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| why-is-node-running | 2.3.0 | MIT | Mathias Buus (@mafintosh) | https://github.com/mafintosh/why-is-node-running |
| ws | 8.23.0 | MIT | Einar Otto Stangvik | https://github.com/websockets/ws |
| yaml | 2.8.1 | ISC | Eemeli Aro | https://github.com/eemeli/yaml |

## 4. 特别说明

- `dsh-web-service` 使用 BSD-3-Clause：允许商业使用和修改，但要求保留版权/许可证文本，并禁止用作者名义为衍生产品背书。SHE 将其作为可选社区插件集成，不代表 DeepSeek 或 dsh-web-service 作者对 SHE 的官方认可。
- `@qwen-code/qwen-code` 的 npm 元数据未声明 `license` 字段；本文件按其上游仓库的 Apache-2.0 许可证记录。实际发布前应再次核对对应版本。
- `@deepseek-ai/dsh`、`@opencode/cli`、Hermes、Pi、Kimi Code、Qwen Code、ZCode 等是各自作者/组织的独立项目。SHE 只是提供可选 runtime recipe 和适配器。
- 原始模型 Provider key 不应进入 sandbox 镜像、构建参数、环境变量或第三方日志；SHE 通过宿主 credential store / model-proxy 注入模型请求。
- 如发现作者、仓库或许可证信息有误，应优先以对应版本的 `LICENSE`、`package.json` 和上游仓库为准，并修正本生成脚本中的外部组件元数据。
