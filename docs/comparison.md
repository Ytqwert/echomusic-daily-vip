# 会员还有效，今天还要尝试升级吗？

关键在于区分三个问题。今天领过畅听吗？今天提交过概念会员升级吗？提交之后，实际到期时间往后移了吗？

0.1.0 会在概念会员仍有效时跳过升级。昨天获得的会员可能在明天才到期，这样的判断会漏掉今天的机会。0.2.0 把当日动作和权益变化分开记录，按北京时间跨日。

## 七份公开源码

链接固定到本次查阅的提交。下表描述代码中可以直接观察到的判断。不同项目使用的活动和接口有差异，代码逻辑不能证明某个账号一定能叠加时长。

| 项目 | 领取与升级的处理 | 对本插件的启发 |
| --- | --- | --- |
| [xiyingruyi/echomusic-claim-vip](https://github.com/xiyingruyi/echomusic-claim-vip/blob/84e553bebfe0e35dcf32af56c48e493766b8364d/index.js#L186-L230) | 自动流程分两次尝试。第一步抛错后仍会进入第二步。[面板状态判断](https://github.com/xiyingruyi/echomusic-claim-vip/blob/84e553bebfe0e35dcf32af56c48e493766b8364d/index.js#L128-L172)还参考到期日是否晚于今天和本地乐观标记。 | 区分展示状态与实际执行条件。保留两步流程，登录、验证或领取结果不明时暂停后续提交。 |
| [charlisang/kugou-daily-checkin](https://github.com/charlisang/kugou-daily-checkin/blob/2d9b45c34441a9077bef96a0331f4daef026ae81/index.js#L167-L219) | 对返回值和异常里的 `131001` 都视为已领。自动升级要求本次成功、并非已领、开关开启。 | 已在手机领取的用户可能漏掉升级。已有当天记录时仍独立检查升级。 |
| [YTDB0/echo-auto-vip](https://github.com/YTDB0/echo-auto-vip/blob/a1e6f0b389eb8c84c3955d14a1903d1fd1ae8a51/index.js#L383-L431) | 用 `lastUpgradeDate` 单独记日期，收到 `297002` 也会记下当天。手动流程有强制选项。 | 记录当日升级尝试，手动和自动共用次数限制。重复提示不足以证明延长。 |
| [zhangye151/kugou-checkin](https://github.com/zhangye151/kugou-checkin/blob/d64f0d62731f9bff85a028867077a74de39bab97/kugou-checkin/index.js#L658-L710) | 找最早过期的权益，按到期前约 3 小时安排续签，再检查当天签到日期。 | 适合围绕到期点安排任务。这里选择每天检查，因为活动按日记录，多个产品的到期时间可能不同。 |
| [HaydenXue/echo-music-daily-vip-claim](https://github.com/HaydenXue/echo-music-daily-vip-claim/blob/69b4f2e629ed4a7fe00511df241a6e9a0b73944b/index.js#L790-L847) | 领取遇到 `131001` 后可以继续[升级步骤](https://github.com/HaydenXue/echo-music-daily-vip-claim/blob/69b4f2e629ed4a7fe00511df241a6e9a0b73944b/index.js#L523-L551)，其他领取错误会中止此流程。 | 识别明确的已领结果，未知异常不盲目进入下一步。 |
| [LightEastDS/EchoMusic_Auto_Checkin](https://github.com/LightEastDS/EchoMusic_Auto_Checkin/blob/3e9af9e8a2db393090d76aa4f840115a8309d8a1/index.js#L1102-L1135) | 自动流程分开检查 `dailyVip` 和 `upgradeVip`。另有[会话和周期检查](https://github.com/LightEastDS/EchoMusic_Auto_Checkin/blob/3e9af9e8a2db393090d76aa4f840115a8309d8a1/index.js#L1673-L1717)。 | 按账号和日期分别记录两步。插件在登录与跨日触发，避免定时重复提交。 |
| [rurucxk/echomusic-kugou-checkin-source](https://github.com/rurucxk/echomusic-kugou-checkin-source/blob/1a56d98c67e2573c55d8effde219018f3b31f90a/kugou-checkin/index.js#L526-L562) | 听歌签到使用独立的当日完成标记，成功或明确已领才记完成，支持[启动与定时检查](https://github.com/rurucxk/echomusic-kugou-checkin-source/blob/1a56d98c67e2573c55d8effde219018f3b31f90a/kugou-checkin/index.js#L829-L845)。 | “已尝试”和“已确认”分开存。该活动与这里的概念会员升级不同，不能直接用其结果推断能续期。 |

EchoMusic 早期版本的[用户状态模块](https://github.com/hoowhoami/EchoMusic/blob/v2.2.7/src/renderer/stores/user.ts)提供了历史背景。当前实现调用 EchoMusic 2.3.2 的[用户接口](https://github.com/hoowhoami/EchoMusic/blob/v2.3.2/src/renderer/api/user.ts#L365-L399)，通过[插件接口代理](https://github.com/hoowhoami/EchoMusic/blob/v2.3.2/src/renderer/plugins/kugou.ts)使用当前会话。项目独立实现上述状态判断，源码包没有收录第三方插件文件。

## 0.2.0 的判断顺序

1. 核对当前账号、北京时间和本机当天记录。若可解析的服务端日期与本机北京时间不同，停止操作。
2. 先读当月领取记录和会员详情。当天已领则跳过畅听领取。需要提交时，先把该步记作提交中，保存成功后再调用宿主。
3. 领取受理或提示已领后，重新取月记录和会员详情。**在升级开始前**保存概念会员到期时间，避免把前一步产生的变化计入升级。
4. 当日已有畅听记录、领取受理或提示已领，且已开启升级、本机今天尚未提交升级时，尝试一次。原有会员是否有效不影响这一步。
5. 再查同一产品的到期时间。仅在前后时间均可比较且新时间更晚、权益有效时显示“已延长”。原来未生效、现在有效时可显示“已生效”。只有受理回执时保留待核对状态。
6. 若仍待核对，约 25 秒后安排一次只读复核。用户也可点击“刷新状态”。切换账号、跨日或停用插件会使旧任务失效，已经发出的请求无法撤回。

### 场景示例

以下时间是示例数据，服务端自行决定资格和时长。

| 情况 | 本次提交 | 如何看结果 |
| --- | --- | --- |
| 昨天领的会员尚有 15 小时，今天尚未领 | 先领取，符合条件后升级 | 以升级前后的概念会员时间为准 |
| 手机已领取畅听，电脑今天没有升级记录 | 只尝试升级 | 已有的会员状态不会挡住尝试 |
| 升级前到期时间为 12 月 16 日 09:30，之后变为 12 月 17 日 09:30 | 不重复提交 | 已延长，面板保留原到期时间 |
| 升级已受理，时间仍为 12 月 16 日 09:30 | 只读复核 | 续期待核对 |
| 返回 `297002`，到期时间没有增加 | 今天不再升级 | 提示无需重复，不确认新增时长 |
| 网络中断，无法判断是否已被受理 | 同一步今天不再提交 | 可通过刷新核对后续记录 |
| 需要验证或重新登录 | 暂停当日写入 | 在官方客户端处理，保留当前记录 |

本机的记录无法同步其他设备的升级尝试。日期切换只会重置当天的尝试机会。实际变化也可能来自另一设备或其他活动，因此“已延长”只代表观察到变化，无法归因到某一次请求。

[返回说明](../README.md) · [关键逻辑](../plugin/index.js) · [行为测试](../tests/checkin.test.js) · [生命周期测试](../tests/lifecycle.test.js)
