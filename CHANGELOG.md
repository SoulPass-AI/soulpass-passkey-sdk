# Changelog

## 0.14.0 — 未发布（读、代付签 Solana v2 交易；认 ML-DSA-44 authority；第三方能独立验证 signMessage）

- **`signMessage` 返回一个 `Uint8Array`（破坏性）**：`0x03 ‖ 钱包 PDA ‖ ML-DSA-44 公钥 ‖ 签名`，共 3765 字节，形状与其他
  wallet-adapter 钱包一致。原来返回的 WebAuthn 断言由 P-256 passkey 签出，而钱包的 authority 已是 ML-DSA-44 钥，链上没有
  那把 P-256 公钥，第三方无从验证归属；`authenticatorData` / `clientDataJSON` 随之删除。原文（`domainSeparate`）不变。
- **`verifySignedMessage(connection, { message, origin, address, signature })`（破坏性）**：改为异步，一次验完签名和归属：
  `address` 是该钱包的主 vault，钥是链上当前的 authority（钱包未上链时，是推出其地址的创世钥），且
  threshold 为 1：需要多把钥的钱包，一把钥不能代表它。读链失败抛错，不返回 `false`。
  跨语言向量 `message-signature-vectors.json`。
- **adapter 能静默重连**：`autoConnect()` 从 localStorage 恢复上次的连接，不开弹窗；adapter 的 `restoreSession` 随之删除
  （核心 `SoulPassWallet.restoreSession` 保留）。
- **必须与后端切换同步上线：dual-channel relay 改走 `/api/mailbox/sign-channels/{request,cancel,result}`**，旧路径在新后端
  上是 404；连旧后端时 relay 这条腿不通，只剩弹窗。
- **`SolanaTransaction` 读写 v2（0x82，SIMD-0759）**：签名区按方案解码（Ed25519 / ML-DSA-44），每把 ML-DSA-44 公钥必须
  推出它所代表的签名者地址，落在 ed25519 曲线上的 bump 与链上程序一样拒绝；上限 8192 字节。`sign` / `addSignature` 填 Ed25519 签名者（代付方），不验 ML-DSA 签名。
  `version` 与 `SolanaMessage.version` 的类型从 `1` 变为 `1 | 2`；`optimizeV1Transaction` 拒绝 v2。
- **`compileV2Transaction` 与 `SolanaTransaction.addTypedSignature`**：编译未签的 v2、填入 ML-DSA-44 签名（只查长度，
  验签由集群做）。ML-DSA-44 签 `message.serialize()`，context 是签名者地址的 32 字节。
- **`optimizeV2Transaction`**：在 typed signer 签名之前测资源（v2 的签名盖住资源配置，签后不能再改）。
- **`SolanaTransaction.id()`**：集群认的交易 ID，v1 是首签名（base58），v2 是消息的 BLAKE3（64 位小写 hex）。
  dual-channel relay 的结果两种都收。
- **`MachineWalletDisc.ProvideSignerEvidence`（26）、`SigScheme.MlDsa44`（3）**：`parseWalletState` 能读抗量子根的钱包；
  `effectiveAuthorityKey` 对这种槽抛错（槽里是公钥的哈希，不是公钥）。
- 向量 `solana-v2-ml-dsa-44-tx.json` 逐字节取自 soulpass-swift-sdk。v2 交易还没有在任何集群上实测。
- **`SoulPassWalletAdapter.icon` 换成 soulpass 的火**：dApp 的钱包列表里显示的那一枚。`name` 是 dApp 认这个钱包的标识，不变。

## 0.13.0 — 2026-12-16（relay 切到 matrix-market 新 wire；删除 productType）

破坏性变更，不保留旧形态。

- **必须与后端切换（matrix-market 接管 `/api/user/v1/**`）同步上线**：0.13.0 只认新 wire，连 Java 后端时 relay
  读不到结果；0.12.0 及更早的版本连新后端会失败——切换时 CORS 不放行 `X-Matrix-Response-Mode`，旧版的
  relay 请求过不了预检，只剩弹窗这条腿（app 接管的签名请求领取不到）。旧版不能留在线上。
- **dual-channel relay 用新 wire**：成功体是裸 payload，错误是 RFC 7807 problem 文档。
  - 轮询只在 2xx 时读结果；problem 文档（自带数字 `status`）一律不当作回答。
  - 轮询遇到 429 按 problem 的 `retryAfterSec` 退避（跨源读不到未暴露的 `Retry-After` 头），没有就等 10 s。
  - 请求只带 `content-type`，不再发 `X-Matrix-Response-Mode`。
  - payload 只带后端声明的字段：多一个键后端回 400，relay 腿会静默失效。
- **删除 `SoulPassWalletConfig.productType`**：它唯一的作用是决定转发出去的 JWT 落进 matrix-user 的哪个命名空间。
  新后端只有一套身份、没有命名空间，signin 也不再收 `clientProductType` / `clientOrigin`。随之删除：CONNECT
  载荷里的 `productType`、未配置 productType 的 console 警告；`SoulPassProvider` 默认 sessionStorage key 改为
  `soulpass:connection`（不再按 productType 分）。
- **删除会话转发**：`SoulPassSession` 类型、`wallet.session` / adapter 的 `session` getter、`'session'` 与
  `'soulpass-session'` 事件、`useSoulPass().session`、`ConnectResult.session`、`restoreSession` 的 `session` 字段。
  弹窗不再在 CONNECT_SUCCESS 里转发 access token（soulpass-ai 6c6642f2）：新 token 15 分钟、没有 refresh，
  唯一的消费者 tens.gg 不随这次迁移。`restoreSession` 只恢复两个地址。
- payments（PaymentIntent，仍在 Java matrix-system）不变，`X-Matrix-Response-Mode` 只在 payments provider 里保留。

## 0.12.0 — 2026-12-03（optimizeV1Transaction 可加固定 CU 余量）

- **`optimizeV1Transaction` 的 options 新增 `computeUnitHeadroom`**（`resourcesFromSimulation` 第三个参数）：
  `computeUnitLimit = min(1.4M, ceil(实测 × 1.1) + headroom)`，默认 0，行为不变。
  给 CU 在两次模拟之间波动超过 10% 的程序用：Jupiter Lend 需要计提兑换价时多走约 10–12k CU，
  客户端模拟和 sponsor 模拟可能落在不同分支。余量的值由调用方定义（与 Swift SDK c1b9f1d1 同一规则）。

## 0.11.0 — 2026-12-03（signMessage 绑定请求来源；restore 校验 vault 归属；relay 截止时先问结算方）

破坏性变更，不保留旧形态。

- **signMessage 的签名只对请求它的 origin 成立**：challenge 原文改为
  `'\x19SoulPass Signed Message v2:\n' || u32le(len(origin)) || origin || u32le(len(message)) || message`，
  origin 取浏览器报给钱包弹窗的 opener origin。旧原文直接删除，旧签名不能冒充新签名。
  `domainSeparate(origin, message)` 的 origin 必填，非规范 origin 抛 `TypeError`。
  字节契约是 `tests/fixtures/message-domain-vectors.json`，soulpass-ai 钱包弹窗固定了一份字节副本。
- **新增 `verifySignedMessage`**（`./protocol`）：校验 challenge、clientDataJSON、rpIdHash、UP/UV 和 P-256 签名。
  返回 `true` 不证明新鲜度和钱包归属：nonce 和「公钥是预期钱包的 authority」仍由调用方检查（见 README）。
- **`restoreSession` 要求 `walletAddress` 是 `accountAddress` 的主 vault**：校验在核心
  `SoulPassWallet.restoreSession`，React provider、原生用法和 adapter 都经过它。原来只有 adapter 校验，
  被改写的地址能经 React 恢复成任意收款地址。PDA 派生改为不依赖 web3 的单一实现（`wire-format/program-address.ts`），
  与 web3.js `findProgramAddressSync` 对拍。
- **`getWalletState` 只读程序拥有的账户**：被转入 SOL 的未部署钱包 PDA 仍按未部署处理。
- **弹窗消息必须来自当前打开的弹窗**：没有弹窗时，不再接受 source 为 null 的消息。
- **dual-channel 签名**：
  - 截止时先 cancel relay mailbox，再判定结局。app 已 commit 时等结果，宽限期内结果没回来就报
    `SIGN_FAILED`（「先查链再重试」），不再报 `TIMEOUT` 引导 dApp 重发一笔正在上链的交易。
  - 流程不是因 relay 的回答而结束时（弹窗胜出、取消、超时），关闭 relay mailbox。
  - relay 的 `completed` 必须带 64 字节 base58 交易签名，否则报 `PROTOCOL_ERROR`。
- **`./protocol` 不再导出 relay 客户端**：`SignChannelClient`、`generateChannelId`、相关类型和
  `deriveApiUrl` 只供 SDK 内部的 dual-channel 签名使用。
- **pay()（direct 模式）**：创建出的 intent 必须与请求一致，包括价格、币种、网络、收款地址、金额和订单引用
  （`merchant.orderId`），否则报 `PAYMENT_INTENT_INVALID`。prepare 锁定的结算项必须与所选项逐字段一致，
  只比对 id 不再算数。金额换算与地址比较和 webhook 校验共用一份实现。
- 附上 MIT LICENSE 全文（版权方 SoulPass AI）。

## 0.10.0 — 2026-12-01（webhook 必须绑定链与资产；弹窗窗口归属；删旧兼容）

破坏性变更，不保留旧形态。

- **`assertPaymentWebhookMatchesOrder` 的 `assets` 必填**：订单必须写明接受的 `(chainId, assetAddress)`，
  事件落在别的链或别的代币合约上一律 `asset_mismatch`；不传或传空表则任何事件都不匹配。
  原来不传时只比币种代码，任意链（含测试网）上同名代币的同额转账都能通过。
- **弹窗窗口归最后打开它的流程**：所有流程共用一个具名窗口，后一个流程打开时前一个的页面已被导航走。
  前一个流程此后不能再关窗、摘监听或向窗口发消息；它若在等“窗口被关”，立即按 `POPUP_CLOSED` 结束，
  若还有另一条通道（relay）在跑则继续等那条通道。原来旧流程结束时会关掉新流程的窗口。
  弹窗被拦截（`POPUP_BLOCKED`）不夺走任何流程的窗口。
- **错误消息不再带 `"CODE: "` 前缀**：`err.message` 只是给人看的说明，分支一律用 `err.code`。
  轮询中止的消息不再以 `ABORTED:` 开头（`code` 仍是 `CANCELLED`）。
- CONNECT 与 relay 载荷里的 `productType` 是普通字段（未配置时为 `undefined`），不再为旧弹窗特意省略键。

## 0.9.0 — 2026-11-29（machine-wallet 60c9306：SessionExecute 带余额约束）

`layout_kat.json` 原样重拷。破坏性变更，旧布局链上已拒（invalid instruction data）。

- **`buildSessionExecuteIxData` 必须传 `bounds`**：布局改为 `[5] | generation | bounds | inner_count | inner`，
  约束段与 ExecuteBounded 逐字节一致、语义一致（`encodeBalanceBounds` / `swapBalanceBounds` 共用）。
  不点名的 mint 不得减少：空约束只能收不能付。
- `decodeSessionExecuteIxData` 返回 `bounds`。
- `validateBalanceBounds`：链上 `BalanceBounds::from_bytes` 的规则只写一处，编码和解码共用。

## 0.8.0 — 2026-11-28（machine-wallet 8f74a45：ExecuteBounded）

与 machine-wallet ExecuteBounded（disc 25）逐字节对齐；`signed_message_kat.json` 与 `layout_kat.json` 原样重拷（60 条签名向量）。

- **ExecuteBounded**：`ExecuteOperation.bounds` 选 disc 25，owner 签的是结果（每个 mint 金库净余额的最小变化），
  不是路由。`encodeExecute` 同源产出 `operationHash`（tag `machine_wallet_execute_bounded_v1`，bounds 位于
  vault_index 与 inner_hash 之间）与 ix 数据；与 `ephemeralSignerBumps` 互斥。
  `encodeBalanceBounds`（`wire-format/balance-bounds.ts`）按链上 `BalanceBounds::from_bytes` 拒绝：多于 8 条、kind > 1、同一 mint 两次。
- **`swapBalanceBounds({ inputMint, amountIn, outputMint, minOut })`**：一笔 swap 的两条约束只在这里定义——
  输入 kind 0（最多流出 amountIn），输出 kind 1（至少流入 minOut）；SOL / wSOL 一律写全零 mint。
- `decodeExecuteIxData` 认 disc 25，返回 `bounds`；新增 `MachineWalletDisc.ExecuteBounded`、`MAX_BALANCE_BOUNDS`、
  `BalanceBoundKind`、`EXECUTE_BOUNDED_TAG`。
- **错误码**：新增 78 `BalanceBoundViolated`（整笔回滚、nonce 未消耗；展示为成交少于最低值，不要放宽约束重试）。
  69 / 74 改名为 `VaultAuthorityChangeDenied` / `VaultAuthorityDenied`（数值不变，破坏性：按名字引用的要改）。

## 0.7.0 — 2026-11-23（machine-wallet 多 vault）

与 machine-wallet 多 vault 协议逐字节对齐（三个 KAT 原样重拷）。破坏性变更，不保留旧形态。

- **vault 按 u16 索引派生**：vault `i` = `find_program_address([machine_vault, wallet, i LE], program)`，
  canonical bump。新增 `deriveVaultPda(wallet, vaultIndex)`（`./protocol`）与 `MAIN_VAULT_INDEX = 0`。
  派生函数自己打品牌：`deriveVaultPda().address` 是 `VaultPdaKey`，`deriveWalletPda().address` 是 `StatePdaKey`；
  删除 `./solana-adapter` 的 `deriveVaultPDA`（改用 `deriveVaultPda(wallet, i).address`）。
- **钱包账户头 186 → 153 字节**：去掉 `vault_bump` 与 `vault`，`MachineWalletState` 删除 `vaultBump` / `vault`。
- **会话账户头 109 → 112 字节**：`vault_index` u16 @109、该 vault 的 canonical bump u8 @111（合约用，SDK 不读），
  `SessionState` 新增 `vaultIndex`；`sessionAccountSize` = 852 + 32P + 96C（980..1588）。
- **Execute / CloseWallet 从一个操作值编码**：`encodeExecute(op: ExecuteOperation)` 一次产出
  `{ operationHash, data, wallet, vault, remainingAccounts }`，`encodeCloseWallet(op)` 产出
  `{ operationHash, data, vault }`；签名的 `vault_index`、ix 的 `vault_index`、账户 3、remaining 顺序与
  bumps 同源，无法分叉。`computeExecuteMessage`、`computeExecuteEphemeralMessage`、`buildExecuteIxData`、
  `computeCloseWalletMessage`、`buildCloseWalletIxData` 不再从 `./protocol` 导出。
- **新增与编码器配对的解码器**（`./protocol`）：`decodeExecuteIxData`（disc 1 / 16）、
  `decodeSessionExecuteIxData`、`decodeCreateSessionIxData`，逐条对齐链上 `instruction.rs` 解码器（另拒空 inner），
  畸形数据抛 `Error`。中继侧（matrix-contract sponsor）据此读载荷，不再手写偏移。
- **必填 `vaultIndex`（无默认值）**：`ExecuteOperation`、`CloseWalletOperation`、
  `SessionParams`（进入 `hashSessionData` 与 `buildCreateSessionIxData`）。SessionExecute 线格式不变。
- **签名请求以钱包身份命名钱包**：`SIGN_TRANSACTION` / `SIGN_MESSAGE` 载荷与中继 `SignChannelPayloadInput`
  的 `walletAddress` 改为 MachineWallet state PDA（`StatePda`，类型上不接受 vault），`SIGN_TRANSACTION`
  新增必填 `vaultIndex`（u16，当前恒为 `MAIN_VAULT_INDEX`）。签名端（popup / iOS）只认自己的钱包 PDA，
  自行从 `(walletAddress, vaultIndex)` 派生要展示和签的 vault，不再信任 dApp 给的 vault 地址。
  `SoulPassWallet.walletAddress` / `publicKey` 仍是主 vault（收款地址），不变。

## 0.6.0 — 2026-11-03（machine-wallet f3b7746：撤销与 recovery 否决不再被计数器抢先）

与 machine-wallet `f3b7746` 逐字节对齐（`signed_message_kat.json` 原样重拷，`layout_kat.json` 不变）。
破坏性变更，未发布基线不保留旧形态。

- **`computeRevokeSessionMessage` 改绑 `sessionCreatedSlot`**（`SessionState.createdSlot`，取代
  `generation`）：续期改 generation 但不改 created_slot，预签的撤销因此能跨续期落地。
  `SessionGenerationBound` 换成 `SessionIncarnationBound`。
- **`computeCancelRecoveryMessage` 改绑待决提案**：计数器位置是 `etaSlot`（钱包的 `recoveryEta`），
  载荷追加目标 root 的 `sigScheme || pubkey`（`pendingRoot`）；不再绑 G，所以只需门限的
  AdvanceNonce 无法饿死 root 的否决。
- KAT：`set_threshold` / `close_wallet` / `set_recovery_threshold` 的 governance nonce 夹具改为 17。
- 错误 69 现在也覆盖向已有外部 delegate / close authority 的 vault token 账户注资；74 也覆盖
  列有 vault 的 token multisig 与 ATA `RecoverNested`。

## 0.5.0 — 2026-10-18（相对 0.4.0 的全部变更）

0.4.0 之后的六次未发布迭代（原 0.5.0 … 0.9.0）统一为这一个版本：它们都没有发 npm、也没有进生产，
`v0.6.0` / `v0.7.1` / `v0.7.2` 三个 tag 已撤回。下列各节按时间倒序保留原记录，**后一节覆盖前一节**
（例如原 0.5.x 的 v2 入口已在原 0.6.0 删除）；与 0.4.0 相比全部是破坏性变更。

### 原 0.9.0 草稿 — 2026-10-18（支付尝试绑进签名操作）

- `PaymentExecution` 携带 `paymentReference = soulpass:payment:v1:<attemptId>`：EVM 批次以一笔零地址、零值的
  标记调用收尾，Solana `Execute` 带一条内容相同的 Memo（详见 `PAYMENTS.md`）。
- payment-binding（`paymentReferenceFor`、`paymentMarkerCall`、`paymentMemoData`）从 `./protocol` 导出给弹窗；
  商户 SDK 不重算绑定，由弹窗对照规范 attempt 强制。
- single-flight 槽位按 session 持有：已取消 session 的迟到请求不能释放后继者的槽位，也不能改写自己的取消结果。
- 文档写明 test 与 production 共享按 RP 划分的 PRF 访问。

### 原 0.8.0 草稿 — 2026-10-05（machine-wallet c455a30：session 'T'、cash_credit、续期绑定 prior_generation）

与 machine-wallet `c455a30` 逐字节对齐（`layout_kat.json` / `signed_message_kat.json` 原样重拷）。
破坏性变更，未发布基线不保留旧形态。

- `SESSION_ACCOUNT_TAG = 0x54`（`'T'`）；`'S'`（0x53）退役，进入 `RETIRED_ACCOUNT_TAGS = [0, 1, 2, 0x53]`。
- `CASH_MINT_STATE_SIZE = 96`：cash 条目末尾新增 `cash_credit` u64（偏移 88）。
  `CashMintState.cashCredit`；`sessionAccountSize(P, C) = 849 + 32P + 96C`（977..1585）。
- `parseSessionState` 只认 `'T'` 且长度精确，并镜像程序 `deserialize` 的新不变量：
  `cashCredit ≤ lifetimeCap`、`cashCredit` 与 `lifetimeSpent` 不同时非零；非 NET_EXPOSURE
  session 不得有 credit、计数不得超上限（NET_EXPOSURE 续期可把上限降到未偿本金以下，照样可读）；
  活跃 sleeve mint 不得同时是 cash mint。
- **`computeCreateSessionMessage` 新增必填 `priorGeneration`**：签名载荷为
  `… || session_nonce || prior_generation || session_data_hash`。续期（同一 PDA 上活着的
  NET_EXPOSURE session）传该账户的 `generation`，新建传 `0n`；缺省在类型上报错、运行时抛 `RangeError`。
- 指令字节、policy wire、`hashSessionData` 不变。

### 原 0.7.2 草稿 — 2026-10-03

- `fetchComputeUnitPriceMicroLamports(rpc, writableAccountKeys, { priorityLevel? })`：与
  `estimateComputeUnitPriceMicroLamports` 同一算法（Helius `High` → `getRecentPrioritizationFees` p75，
  封顶 `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS`），但估价不可用时 **reject** 而不是返回 `0n`，所以它的
  `0n` 只表示样本为零。给有自己失败策略的付款方（matrix-contract sponsor 自发交易：失败按有界回退价出价）。
  `estimateComputeUnitPriceMicroLamports` 行为不变（失败 → `0n` + `console.warn`）。
- 含 `f6f5b23` 的 v1 交易辅助简化（无线格式变化）。

### 原 0.7.1 草稿 — 2026-10-03（D6：优先费价格来源）

- `estimateComputeUnitPriceMicroLamports(rpc, writableAccountKeys, { priorityLevel? })`：按交易写锁账户
  定价。先 Helius `getPriorityFeeEstimate`（accountKeys 模式、`High`，不传序列化交易）；方法不可用
  （公共节点）退到 `getRecentPrioritizationFees` 非零样本 p75；再失败返回 `0n` 并 `console.warn`，
  从不阻断发送。价格封顶 `MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 1_000_000n`（µL/CU），总费仍封顶
  `MAX_PRIORITY_FEE_LAMPORTS`。
- `SolanaRpcSource = string | Connection | SolanaJsonRpcCall`（`(method, params) => result`），
  `toSolanaJsonRpcCall` 归一；调用方可传后端 JWT 网关（`/user/v1/openagent/rpc/solana`→Helius）。
- `writableAccountKeys(source)`：v1 交易 / 消息、web3 `VersionedTransaction`（v0 ALT 需传表）/
  `Transaction`、`{ payerKey, instructions }` 草稿的写锁账户，费付者在前。
- `resolvePriorityFeeLamports({ rpc, writableAccountKeys, computeUnitLimit, computeUnitPriceMicroLamports? })`：
  显式价格优先，否则估价；外部钱包 v0 / legacy / v1 编译在实测资源后用它定总费。
- **行为变化**：`optimizeV1Transaction(rpc, tx, { computeUnitPriceMicroLamports?, priorityFeeRpc? })`
  不传价格时不再保留草稿总费，而是按交易写锁账户估价（问 `priorityFeeRpc`，缺省 `rpc`，与模拟并行）；
  显式价格（市场 Jupiter 腿、CLI `--cu-price`）照旧优先。`rpc` 也接受 JSON-RPC caller。
- **修复（`d30b9d5`）**：外部钱包 v0 / legacy 编译把 ComputeBudget 指令**追加**在调用方指令之后
  （0.7.0 为前缀），固定下标（如 0 号 Ed25519 预编译）保持有效。

### 原 0.7.0 草稿 — 2026-10-03（machine-wallet 1853b6e：v1 交易、N/S/G 三计数器、session generation）

与 machine-wallet `1853b6e`（含 `acd4a62`）逐字节对齐。均为破坏性变更，未发布的
基线不保留旧形态。

#### 交易格式（新入口 `@soulpass/passkey-sdk/solana-transaction`）

- 一方交易只有 v1：`SolanaTransaction` / `SolanaMessage` / `compileV1Transaction`
  （Kit 8.2.0 编解码，0x81、账户内联 ≤ 64、config 带 CU / loaded-accounts / **总**优先费
  （lamports）/ 可选 heap，签名在尾部，含签名 ≤ 4096 字节）。v1 内出现 ComputeBudget
  指令即拒绝；超限抛 `SolanaTransactionCapacityError`，不拆不降级。
- `MAX_PRIORITY_FEE_LAMPORTS = 1_400_000n`（与 Swift SDK、sponsor 同一上限），
  `compileV1Transaction` 超限即抛。
- `priorityFeeLamportsFromPrice(computeUnitPriceMicroLamports, computeUnitLimit)`：
  市场 `computeUnitPriceMicroLamports`（µL/CU 十进制字符串）× 实测 CU → v1 总费，
  `ceil(price × cu / 1e6)`，封顶于上限。`optimizeV1Transaction(rpc, tx, { computeUnitPriceMicroLamports })`
  在模拟（+10% 余量）后用它定总费；不传则保留草稿总费。
- 外部钱包协商：`selectExternalWalletTransactionVersion`（有 1 选 1，否则 0，否则
  `'legacy'`；都没有即报错）与 `compileExternalWalletTransaction`（签名前定格式；0 / legacy
  由 `computeBudgetInstructions(resources)` 派生 CU limit / CU price
  `ceil(total × 1e6 / cu)` / loaded-accounts / heap 前缀，v0 可带调用方 ALT，1232 字节上限）。
  tens-gg / soulpass-ai 只调用它，不留本地副本。
- dApp 输入接受 legacy / v0 / v1：`normalizeDappTransaction(input, connection)` 经 RPC
  解析 v0 ALT（缺失或已停用即报错），`stripComputeBudget` 丢弃 dApp 的 CU / 价格 /
  loaded-accounts（保留 32–256 KiB、1 KiB 步进的 heap），产出待包进 Execute 的无签名 v1
  草稿；已签名输入拒绝。`SoulPassWalletAdapter.supportedTransactionVersions` 为
  `{'legacy', 0, 1}`，带 ComputeBudget 前缀的 Anchor 草稿不再抛错。
- `SignTransactionOptions.altAddresses` 与 SIGN_TRANSACTION 的 `altAddresses` 删除。

#### 计数器（D4）

- 钱包头 186 字节：`session_nonce`（S）@170、`governance_nonce`（G）@178；
  `MachineWalletState.sessionNonce` / `.governanceNonce`。`nonce` 仍是资金计数器 N。
- `compute*Message` 不再接受通用 `nonce`，按操作取各自的计数器：
  `FundsNonceBound.fundsNonce`（Execute、ExecuteEphemeral、AdvanceNonce、
  OwnerCloseSession、CreateSession）、`SessionNonceBound.sessionNonce`（BumpEpoch；
  CreateSession 另带 `sessionNonce` 于 session-data hash 前）、
  `SessionGenerationBound.generation`（RevokeSession）、
  `GovernanceNonceBound.governanceNonce`（RotateRoot、Propose/Cancel/ExecuteRecovery、
  AddAuthority 批准与 PoP、RemoveSelf/Other、SetThreshold、SetRecoveryThreshold、
  CloseWallet）。`AuthorityMessageBase` 删除，改为 `WalletMessageScope` + 上述四型。
- Session 头 109 字节：`generation` @101（`SessionState.generation`）。CreateSession 只消耗
  N，新 session 的 generation = N + 1（`nextSessionGeneration(state)`）。
  `buildSessionExecuteIxData({ generation, … })`、`buildSelfRevokeSessionIxData(generation)`、
  `buildCloseSessionIxData(generation)`。
- `REVOKE_SESSION_ACCOUNTS` 的 wallet 改为只读（RevokeSession 不消耗计数器，可预签、可并行）。
- 错误码：`76 SessionGenerationMismatch`（授权已变；不得刷新 generation 后重签旧意图）、
  `77 RecoveryAlreadyPending`（已有待定恢复；展示它，不重试）。
- 治理法定人数预检：`governanceQuorum` / `assertGovernanceQuorum`（SetThreshold(k) 需
  root + max(旧, k)；SetRecoveryThreshold(k) 需 root + max(spending, k)；AddAuthority 需
  root + threshold；两种移除需幸存密钥满足移除后阈值，被移除的密钥不计）。

#### 删除

- `resourcesFromComputeBudget`（市场改发 `computeUnitPriceMicroLamports`；dApp 输入只剥离，
  不翻译）。

#### 其他

- KAT：三份程序向量重新逐字节拷贝（`revoke_session` 三条哈希随 generation 改变；字段名
  `governance_nonce_le` / `session_nonce_le` / `generation_le`）。`check-fixtures` 改为与
  `machine-wallet/program/tests/vectors` 比对（不再与 Swift 副本比对）；`solana-v1.json`、
  P-256 向量仍与 Swift 共享。
- 依赖：`@solana/kit` 8.2.0、`@noble/curves` 1.9.7；peer `@solana/web3.js` ≥ 1.99.0。

### 原 0.6.0 草稿 — 2026-09-30（machine-wallet 单一布局）

`./protocol` 与 machine-wallet `feat/session-alignment` 程序逐字节对齐。钱包账户、
session 账户、签名消息、指令各只有一种形态：没有版本字段，没有 v1/v2/v0 分支。

#### 账户布局

- **钱包（byte 0 = `'W'`）**：170 字节头（`bump`、`wallet_id`、`threshold`、
  `authority_count`、`nonce`、`creation_slot`、`vault_bump`、`root`、
  `authority_epoch`、`pending_root`、`recovery_eta`、`vault`、`recovery_threshold`）
  + `authority_count` 个 34 字节 authority 槽。`parseWalletState` 只接受
  `walletAccountSize(count)` 字节，拒绝程序 `deserialize` 拒绝的一切；待定 root
  在 eta 为 0 时照样接受（与程序一致）。`MachineWalletState` 字段即上述头字段 +
  `authorities`；`isRoot` / `findAuthority`。
- **Session（byte 0 = `'S'`）**：`parseSessionState` / `sessionAccountSize(P, C)`；
  `isSessionLive` 与 `SessionExecute` 同判：未撤销、`slot <= expirySlot`（到期槽
  当槽仍有效）、`walletCreationSlot` 与 `authorityEpoch` 仍与钱包相等；session 与
  钱包是否配对由调用方负责。`sessionSolPolicy` 取 SOL 预算。

#### 签名消息与指令

- 19 个操作的 `compute*Message`（标签均为 `_v1`，见 `MACHINE_WALLET_TAGS`）：
  含 `computeRemoveSelfMessage` / `computeRemoveOtherMessage`、恢复三件
  （propose / cancel / execute）、`computeSetRecoveryThresholdMessage`、
  `computeBumpEpochMessage`。`computeOwnerCloseSessionMessage` 不含 destination
  （租金固定退回 session 记录的 rent payer）。
- 完整 disc 表 `MachineWalletDisc`（0–12、15–17、20–24）与 `REJECTED_DISCS`
  （13、14、18、19）；每条指令一个 `build*IxData` 及其账户表（`*_ACCOUNTS`）。
- 所有 builder 统一取单个对象参数（含 `maxSlot`），宽度或字节越界抛 `RangeError`。
  `buildCreateSessionIxData({ maxSlot, ...params })`。
- 账户表与各 processor 的账户顺序、可写性一致：`ADD_AUTHORITY_ACCOUNTS` /
  `REMOVE_AUTHORITY_ACCOUNTS`（治理三账户 + System Program）、`EXECUTE_ACCOUNTS`
  （disc 1 / 16）、`CLOSE_WALLET_ACCOUNTS` 的 vault 与 `SESSION_EXECUTE_ACCOUNTS` 的
  session / vault 可写。
- `buildAddAuthorityIxData` 的 `newThreshold` 可选（默认 0），必须与
  `computeAddAuthorityMessage` 签的值相同。
- inner 指令数必须为 1..=64（`MAX_INNER_INSTRUCTIONS`）；`computeExecuteEphemeralMessage`
  与 `buildExecuteIxData` 同样要求 1..=4 个 bump。
- `buildExecuteIxData`：省略 `ephemeralSignerBumps` 为 Execute（disc 1），1..=4 个
  bump 为 ExecuteWithEphemeralSigners（disc 16），空数组抛错。
- Session 参数：`CashMintPolicy`、`SessionParams`、`validateSessionParams`、
  `hashSessionData`。校验顺序与链上一致（解码器的 program 数量、cash 数量先于
  handler 的字段检查），多处违规时报出程序会报的那一个。

#### 常量、错误码、PDA

- 程序常量（`wire-format/constants.ts`）：账户标签、容量上限、槽数、头尺寸、
  `NATIVE_SOL_MINT` + `isNativeSolMint` 等，每个值只定义一处。
- 程序错误码：`MachineWalletError`、`RETIRED_ERROR_CODES`、`describeMachineWalletError`。
- `deriveWalletPda` / `deriveSessionPda`；种子 `WALLET_SEED` / `VAULT_SEED` / `SESSION_SEED`。

#### 已删除

`WALLET_LAYOUT_V1/V2`、`V1_*` 偏移、`*_V2_TAG` 与 `ADOPT_ROOT_TAG` /
`REMOVE_AUTHORITY_TAG`、`compute*V2Message` / `computeAdoptRootMessage` /
`computeRemoveAuthorityMessage`、`hashSessionDataV2`、`SessionV2Params`、
`SessionCashPolicy`（即 `CashMintPolicy`）、`buildCreateSessionV2IxData`、
`buildAdoptRootIxData`、`MAX_SESSION_ALLOWED_PROGRAMS` / `MAX_SESSION_CASH_MINTS`
（即 `MAX_ALLOWED_PROGRAMS` / `MAX_CASH_MINTS`，后者为 5），以及 `src/wire-format/session-v2.ts`。
下游还会碰到：

- `MachineWalletDisc.CreateSessionV2` / `.AdoptRoot` 删除（18、19 进 `REJECTED_DISCS`）。
- `walletAccountSize(version, count)` → `walletAccountSize(count)`。
- `MachineWalletState` 删除 `version` / `sigScheme` / `authority`（用 `authorities` /
  `root` / `isRoot` / `findAuthority`），`root` 不再为 `null`。
- `EXECUTE_EPHEMERAL_TAG` 同名但值改为 `machine_wallet_execute_ephemeral_v1`
  （原为 `…_v2`），disc 16 的签名哈希随之改变。
- `computeOwnerCloseSessionMessage` 不再接受 `destination`。
- `buildExecuteIxData` 传空 `ephemeralSignerBumps` 抛错（disc 1 请省略该字段）。
- `computeRotateRootMessage` / `buildRotateRootIxData` 的新 root 改用
  `AuthorityKeyOperand`（`sigScheme` / `pubkey`，与 ProposeRecovery 相同），
  原 `newRootSigScheme` / `newRootPubkey` 删除。
- `MACHINE_WALLET_VAULT_SEED` 删除，改用 `VAULT_SEED`（与 `WALLET_SEED` / `SESSION_SEED` 同列）。
- `asVaultPda` / `asStatePda` 删除，改用 `validateVaultPda` / `validateStatePda`。
- `./payments` 的 `PaymentErrorContext` 删除，改用 `SoulPassErrorContext`。

#### 其他

- KAT：`signed_message_kat.json`（57 条 = 19 操作 × 3 域）、`session_data_kat.json`、
  `layout_kat.json` 均逐字节取自程序，`npm test` 校验副本新鲜度。

### 原 0.5.1 草稿 — 2026-09-29（读 v2 钱包）

> 本条描述的是已删除的过渡期程序（v1/v2 双布局）；0.6.0 起不再适用。

#### Fixed

- `parseWalletState` / `getWalletState` / `predictNextExecuteNonce` 读得了
  machine-wallet v2 钱包（version 2 = v1 布局 + `53 + N×34` 处 34 字节 root 槽）。
  v2 程序新建的钱包与 AdoptRoot 过的钱包都是 v2，0.5.0 对它们一律抛错。
  `MachineWalletState` 新增 `root`（v1 为 `null`），`version` 放宽为 `1 | 2`；
  长度按版本精确校验（与程序 `deserialize_inner` 一致，session v2 同版本字节的
  账户不会被当成钱包）；root 必须是现有 authority。
- 新导出 `WALLET_LAYOUT_V1` / `WALLET_LAYOUT_V2` / `walletAccountSize`。
- KAT：`v2_layout_kat.json` 的 `wallet_v2_2auth_passkey_root` 逐字段钉住，session v2
  镜像钉为拒绝；layout 循环加数量断言。

#### Note

- v1 钱包带尾随字节现在报错（此前宽容）；链上不存在此类账户（程序同样拒绝）。

### 原 0.5.0 草稿 — 2026-09-29（machine-wallet v2）

> 本条描述的是已删除的过渡期程序（v1/v2 双布局）；0.6.0 起不再适用。

纯新增，无破坏性变更；与 machine-wallet ca6073d 的 v2 程序对齐。

#### Added

- `MachineWalletDisc.RotateRoot`（17）/ `CreateSessionV2`（18）/ `AdoptRoot`（19）。
- v2 签名消息：`computeCreateSessionV2Message`、`computeRotateRootMessage`、
  `computeAdoptRootMessage`（后两者沿用程序的 `_v1` 标签），以及 v2 钱包上由
  root 签的 `computeRemoveAuthorityV2Message` / `computeSetThresholdV2Message` /
  `computeCloseWalletV2Message`（`_v2` 标签）；对应 `*_TAG` 常量一并导出。
- v2 session：`hashSessionDataV2`、`encodeCashMintPolicy`、`buildCreateSessionV2IxData`，
  以及 `buildRotateRootIxData` / `buildAdoptRootIxData`。
- KAT：`session_data_v2_kat.json`、`v2_layout_kat.json` 与扩到 54 条的
  `signed-message-kat-vectors.json`，均逐字节取自 machine-wallet；原 36 条 v1
  向量逐字节不变（有测试钉住）。

## 0.4.0 — 2026-09-27（审计整改）

0.x 阶段按 semver 惯例以 minor 承载破坏性变更。下列 **Breaking** 条目需要消费方
（soulpass-ai / tens-gg / slabz-io 的 vendor 副本）随同步一起检查。

### Breaking

- **支付：PAYMENT_EXECUTE 送达后的结局重新分类（F1）。** 一旦执行请求投递进
  活的钱包窗口，除签名前的 `USER_REJECTED` 外，关窗/崩溃/`SIGN_FAILED`/
  `BAD_REQUEST`/`NETWORK_ERROR`/商户 `cancel()` 一律以 `PAYMENT_STATUS_UNKNOWN`
  拒绝（带 `paymentIntentId`、`retryable: false`，原错误在 `cause`），`pay()`
  保留恢复凭证。此前这些会以 `POPUP_CLOSED` 等被当成「用户拒绝」，商户可能
  二次收款。discover 阶段关窗仍是 `POPUP_CLOSED`。归类在支付 client 统一完成，
  对任何 `PaymentWallet` 生效：第三方钱包抛出的普通 `Error`、或 resolve 却缺
  `transactionId`，同样是 `PAYMENT_STATUS_UNKNOWN`（此前为
  `PAYMENT_AUTHORIZATION_FAILED` 并丢弃恢复凭证）；钱包本身只上报原始错误码。
- **`useSoulPassPayments().pay()` 对 `PAYMENT_STATUS_UNKNOWN` 改为 reject**
  （仍同时设置 `statusUnknown`/`error`）。此前 resolve `null`，与「用户拒绝」
  无法区分。
- **`isAllowedWebAuthnOrigin(origin, deployment = 'mainnet')`（F4）** 由
  `*.soulpass.ai` 子域规则改为按 deployment 的精确白名单：mainnet/local 仅
  `https://soulpass.ai`，devnet 另加 `https://test.soulpass.ai`，与链上
  machine-wallet `ALLOWED_ORIGIN_HOSTS`、machine-account 1.1.0 一致。新增
  `allowedWebAuthnOrigins`、`PRODUCTION_WEBAUTHN_ORIGIN`、`TEST_WEBAUTHN_ORIGIN`。
- **`walletUrl` 规范化为 origin 并强制 HTTPS（F11）**；HTTP 仅限 localhost /
  127.0.0.1 / [::1]。非法值在构造 `SoulPassWallet` / `createSoulPassPayments`
  时抛 `TypeError`。
- **`restoreSession` 校验持久化状态（F6/F13）**：地址须为规范 32 字节 base58、
  `publicKey === walletAddress`、vault ≠ state PDA，否则抛错；session 仅在
  `expiresAt`（`connect()` 由 `expiresIn` 盖章的绝对毫秒时间）未过时恢复，
  过期或只有相对 `expiresIn` 的旧记录会被丢弃（`wallet.session === null`，
  地址照常恢复）。
- **删除**从未读取的 `SoulPassWalletConfig.endpoint`，以及恒为 `undefined` 的
  `PopupSignSuccessMessage.payload.signedTransaction`。
- **peer 依赖**：`@solana/web3.js` 收窄为 `>=1.95.8 <2`（排除被投毒的
  1.95.6/1.95.7）；`@solana/wallet-adapter-base` 改为 optional peer，不再打进
  `dist/adapters/solana.*`——使用 `./solana-adapter` 的项目需自行安装它。

### Added

- `verifyPaymentWebhook` / `assertPaymentWebhookMatchesOrder` /
  `PaymentWebhookError`（`./payments`）：direct 模式 webhook 验签 + 订单核对
  （F2）。签名只证明链上发生了该笔支付；必须核对 reference、币种、金额、
  收款地址。
- `validateVaultPda` / `validateStatePda` 进入主入口（纯 base58 校验，不再
  依赖 web3.js）；`./solana-adapter` 继续 re-export。
- 错误码 `BAD_REQUEST`；`PopupErrorMessage.code` 补 `BAD_REQUEST`/`SIGN_FAILED`；
  清单外的 popup 码归一为 `UNKNOWN`（F10）。
- `SoulPassSession.expiresAt`。

### Deprecated

- `asVaultPda` / `asStatePda`（无校验 cast）→ 用 `validateVaultPda` /
  `validateStatePda`。soulpass-ai、tens-gg 仍在使用，下个 major 删除。

### Fixed

- `deriveEphemeralSigners` 拒绝非整数 `count`。
- `useSoulPassPayments` 的 client memo 依赖补上 `network`。
- 文档：`signed-message.ts` 中「deployment domain 防测试站签名上主网」的说法
  更正为「只防跨 deployment 重放」；ARCHITECTURE 入口数量更正为 6 个。

### Internal

- 幂等盐缓存从模块级移到 `SoulPassPayments` 实例，删除生产模块中的
  `__resetIdempotencySaltForTests`。
- `base64ToUint8Array` 移入 `encoding.ts`。

### 此前未记录

- `9ca01b9`：支付 intent 的 EVM `submissionPath` 统一为 `/v1/wallet/evm/submit`。

## 0.3.0 — 2026-08-17

首个公开发布版本。0.3.0 在开发期内分两批落地，此处合并为一条发布记录：
下方「早期条目」是 8 月 10 日的包入口分层与类型化错误，其余为 payments
结账入口与 Response Standard v1。

### Added

- **`./payments` entry** — canonical server-owned PaymentIntent orchestration
  for Web2 checkout while preserving the existing arbitrary-transaction wallet
  surface. Includes multichain settlement options, synchronous authorization
  reservation, atomic string amounts and typed recovery errors.
- **Standard HTTP payment provider** — three small JSON endpoints for retrieve,
  prepare and complete, aligned with matrix-backend's `ResponseVo<T>` envelope.
  Client secrets travel in a header rather than URLs; `attemptId` binds prepare
  and complete to the same immutable route.
- **Funded-route selection** — exact atomic USDC balances choose among routes
  the merchant accepts. Solana is the default when funded, with automatic EVM
  fallback and an explicit settlement-option override.
- **Chain-native executions** — Solana keeps the existing sponsored
  MachineWallet submit path; EVM uses the Swift-compatible EIP-7702
  MachineAccount batch path and never introduces ERC-4337.
- **Double-charge-safe reconciliation** — once the wallet returns a chain
  transaction id, any completion failure becomes `PAYMENT_STATUS_UNKNOWN` with
  that id. Integrators are directed to retrieve the same PaymentIntent instead
  of initiating a second payment.
- **`PAYMENT_PREPARING` notice** — the merchant's prepare round-trip is
  invisible to the popup, which could only assume it had started and had no way
  to know which route was chosen. `PaymentAuthorizationSession` gained an
  optional advisory `notifyPreparing(settlementOptionId)` so the checkout window
  can name the actual route instead of guessing.
- **`PopupSession`** — one primitive for the cross-origin channel every
  `begin*` flow opens (click-tick open, READY payload queue, id correlation,
  close-once teardown). `beginSign`, `beginBatchSignTransaction` and
  `beginPaymentAuthorization` now share it instead of hand-rolling three
  copies; each keeps its own termination policy, which is what genuinely
  differs between them.

### Changed

- **Matrix HTTP Response Standard v1.** Every backend call — the three payment
  endpoints and both sign-channel relay legs — now sends
  `X-Matrix-Response-Mode: http-status-v1`, so failures arrive as their semantic
  HTTP status instead of a blanket 200. The `ResponseVo` body is unchanged and
  is still parsed on every response including non-2xx ones, where the server's
  `message` and business `code` live. Two behaviour changes follow: an unpayable
  or expired intent (business code 12003 → HTTP 409) now rejects with
  `PAYMENT_INTENT_NOT_PAYABLE` instead of a generic `PAYMENT_API_ERROR`, and
  `retryable` is no longer `status >= 500` — HTTP 501 is business code 700
  ("feature under development"), permanent, and retrying it only wasted the
  payer's time. Backends that predate v1 ignore the header, so no version gate
  is involved.

- **One error family.** `PaymentError` now extends `SoulPassError`, and the
  payment codes joined the shared inventory, so `isSoulPassError()` narrows
  every rejection `pay()` can produce. Wallet-side codes (`USER_REJECTED`,
  `POPUP_CLOSED`, `POPUP_BLOCKED`) are no longer flattened into
  `PAYMENT_AUTHORIZATION_FAILED` — a decline stays distinguishable from a
  failure. `retryable` / `cause` / `paymentIntentId` / `transactionId` moved
  onto the base class, since a relay-leg `TIMEOUT` is as retryable as an HTTP
  503. Removed `PAYMENT_SESSION_USED`, `PAYMENT_SESSION_CANCELLED` and the
  never-thrown `WALLET_NOT_CONNECTED` in favour of the existing `SESSION_USED`
  / `CANCELLED`.
- **Payment wire types moved to `src/payment-wire.ts`.** The split is now "does
  it cross the popup boundary", not "is it a payment thing": core owns the wire
  shapes and `./payments` consumes them, reversing a dependency that had core
  importing a feature module and split `SoulPassWallet`'s public signatures
  across two homes. Public exports are unchanged — `./payments` re-exports
  every moved type. A guardrail test fails if core imports from `./payments`
  again.
- **Client validation scoped to what the client can justify.** Shape and
  cross-call consistency checks stay (prepared id == retrieved id, settlement ∈
  offered options, payable, unexpired); re-derivation of issuer arithmetic
  (`merchantReceives + fee == amount`, fee-rate ceilings, fee-recipient rules)
  is gone, and an unknown `execution.kind` is forwarded to the wallet rather
  than rejected. Those checks stopped no compromised issuer — it would adjust
  the fields together — while making every new settlement rail or fee model an
  SDK release plus a merchant-wide upgrade. Recorded in the cross-language
  contract inventory.
- **The server owns the decimal scale.** `POST /payment-intents/direct` now
  takes a human price plus an asset code (`{ amount: "10.50", currency: "USDC" }`)
  and scales it using the configured stablecoin's decimals, which it already
  resolved per network in order to validate the caller's copy. The SDK's pinned
  `{ USDC: 6 }` table is gone, so adding a stablecoin is a backend catalog row
  rather than an SDK release plus a merchant-wide upgrade; an unrecognised
  currency is forwarded for the server to accept or reject.
- `pay()` no longer re-fetches the PaymentIntent it just created, removing an
  HTTP round-trip from the checkout path while the popup is already open.
- `@soulpass/passkey-sdk/protocol` now exports the popup postMessage message
  types. The wallet popup had been re-declaring the request envelopes by hand,
  which is how `PAYMENT_PREPARING` could otherwise have shipped handled on one
  side only.
- **`PAYMENT_STATUS_UNKNOWN` is never retryable.** Both status-unknown paths
  (completion failure and confirmation timeout) now set `retryable: false`,
  matching the base-class contract that `retryable` is never set once value may
  have moved. Recovering from it means retrieving the same PaymentIntent —
  `retrieveDirectPayment()` in direct mode — never creating a second one; a
  generic `if (err.retryable) retry()` branch can no longer double-charge a
  reference-less integration.
- **One checkout at a time per client.** A second `pay()` or `beginPayment()`
  while one is in flight on the same `SoulPassPayments` instance rejects
  immediately with the new `PAYMENT_IN_PROGRESS` code instead of opening a
  second popup whose message handler silently clobbers the first session's.
  The slot frees when the pending payment settles or is cancelled. The React
  hook's same-tick ref guard is unchanged and never hits this path.
- **`useSoulPassPayments` exposes `unknownPaymentIntentId`,** extracted from
  the status-unknown error so consumers no longer cast `error` to reach it,
  and `recover()` now takes no argument in the common case — it targets the
  current status-unknown payment by default.

- **Display token threading.** `POST /payment-intents/direct` now returns
  `{ paymentIntent, clientSecret, displayToken }` and
  `POST /payment-intents/retrieve` returns `{ paymentIntent, displayToken }`
  (was a bare PaymentIntent). The SDK validates the token (nonempty), stores it
  beside the client secret in the tab-scoped recovery record (storage key
  bumped to `soulpass_direct_payment_v2:`), and forwards it as a required field
  of the `PAYMENT_DISCOVER` payload — in both direct `pay()` and store-mode
  `beginPayment()`. The wallet popup uses it to fetch canonical intent state
  from the payment API and renders only that; the opener-relayed intent is a
  first-paint hint, not a source of truth, so a page doctoring it changes
  nothing the payer reviews or signs. `PaymentAuthorizationSession.
  getPaymentAccounts` gained the token as a second required parameter, and
  `PaymentIntentProvider.retrieve` now resolves the new
  `RetrievedPaymentIntent` shape.

### Fixed

- The credential-less `POST /payment-intents/direct` endpoint no longer
  reports HTTP 401/403/404 as `INVALID_CLIENT_SECRET` — it sends no secret, so
  the old mapping pointed integrators at a credential that does not exist.
  Those statuses now surface as `PAYMENT_API_ERROR` with a message pointing at
  `paymentApiUrl` misconfiguration.
- A wallet ERROR arriving between the discover and execute legs (for example
  the payer rejecting while the SDK is mid-`prepare`) now surfaces with the
  wallet's own code (`USER_REJECTED`, …) on the next leg instead of degrading
  to a generic `CANCELLED`.
- The SDK no longer closes the checkout window when the wallet reports a fatal
  ERROR: the wallet keeps its explanation on screen and owns that window's
  lifecycle. The SDK detaches its message channel and rejects the pending
  promise; success and dApp-initiated cancel still close the window.

### 早期条目 — 包入口分层与类型化错误（2026-08-10）

#### Breaking: package entry split

The main entry now exports only the integration surface (9 runtime symbols).
The MachineWallet protocol layer moved to a new `./protocol` subpath, and the
wallet-adapter moved out of the main entry (it was already available at
`./solana-adapter`). This keeps dApp autocomplete clean and removes
`@solana/wallet-adapter-base` from the main bundle.

Migration is a one-line import-path change per symbol:

| You imported … from `@soulpass/passkey-sdk` | Now import from |
|---|---|
| `SoulPassWallet`, config/session types, `as*Pda*` casts, `detectInAppBrowser`, `InAppBrowserError` | unchanged |
| `SoulPassWalletAdapter`, `SoulPassWalletName`, `validateVaultPda`, `validateStatePda`, `deriveVaultPDA` | `@soulpass/passkey-sdk/solana-adapter` |
| everything else (protocol constants, `parseWalletState`, `deriveEphemeralSigners`, `wire-format` builders, `base64urlNoPad`, p256 helpers, sign-channel) | `@soulpass/passkey-sdk/protocol` |

#### Added

- **`./react` entry** — `SoulPassProvider` + `useSoulPass()`. Owns the wallet
  instance, persists the connection to sessionStorage (key scoped by
  `productType`), restores silently on reload, clears on disconnect. `react`
  is a new optional peer dependency (`^18 || ^19`).
- **Typed errors** — `SoulPassError` with machine-readable `code`
  (`SoulPassErrorCode` union) plus an `isSoulPassError()` narrower. All
  rejections from `connect()` / `beginSign*()` / `session.send()` now carry a
  code. Message strings keep the historical `"CODE: detail"` shape, so
  existing string-matching keeps working. `InAppBrowserError` now extends
  `SoulPassError`.
- **Runtime guardrails** — `console.warn` when a popup is opened without
  transient user activation (the popup-becomes-a-tab footgun), and once per
  page when `config.productType` is missing (the JWT-in-wrong-namespace →
  401 footgun).

#### Changed

- **`productType` is now optional for third-party integrations.** The wallet
  popup forwards the dApp's postMessage-verified origin to the backend, which
  derives an isolated `ext-{host}` session namespace from it (matrix-backend
  ≥ the paired release). The missing-productType console warning no longer
  claims a guaranteed 401 — it now only nudges first-party products to set
  their canonical name.

#### Fixed

- **`connect()` no longer hangs forever when the user closes the connect
  popup.** It now rejects with `POPUP_CLOSED` within 500 ms, same watchdog
  contract as the sign flows.

## 0.2.0

- Dual-channel signing (popup + relay), in-app browser detection, wallet-state
  projection. Pre-changelog; see git history.
