import { randomBytes } from 'node:crypto'
import {
  DataViewError,
  definePlugin,
  displayName,
  escapeHtml,
  InlineKeyboard,
  type MeijijiContext,
  MODERATION_EVENT,
  type ModerationEvent,
  parseTarget,
  z,
} from '@meijiji/sdk'

/** 本插件的表结构（Kysely 类型） */
interface Tables {
  federation_feds: {
    id: string
    bot_id: string
    name: string
    owner_id: number
    owner_name: string
    created_at: number
  }
  federation_chats: {
    bot_id: string
    chat_id: number
    fed_id: string
    title: string
    joined_at: number
  }
  federation_admins: {
    fed_id: string
    user_id: number
    name: string
  }
  federation_bans: {
    fed_id: string
    user_id: number
    name: string
    reason: string
    by_id: number
    created_at: number
  }
}

type Fed = Tables['federation_feds']
type Ban = Tables['federation_bans']

const MAX_FEDS_PER_OWNER = 5
const MAX_ADMINS = 50
const APPEAL_COOLDOWN_MS = 24 * 3_600_000
/** 记住“这个人在这个群没被联邦封禁”多久，避免每条消息都查数据库 */
const CLEAN_CACHE_MS = 10 * 60_000
const FED_ID = /^[0-9a-f]{12}$/

export default definePlugin({
  id: 'federation',
  name: '联合封禁',
  version: '0.1.0',
  description: '多个群组成联盟，在一个群封禁，所有成员群同步封禁',
  // 在入群验证（captcha，100）之前执行：被联盟封禁的人直接移出，不用再验证
  priority: 110,
  // 私聊里也要用（创建联盟、申诉），所以不限制聊天类型，在命令里自己判断

  config: z.object({
    syncModeration: z
      .boolean()
      .default(true)
      .describe('联盟管理员用 /ban 等普通命令永久封禁时，自动同步为联盟封禁（解封同理）'),
    notify: z.boolean().default(true).describe('在群里执行联盟封禁时发一条提示'),
  }),

  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('federation_feds')
          .addColumn('id', 'text', (c) => c.primaryKey())
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('name', 'text', (c) => c.notNull())
          .addColumn('owner_id', 'bigint', (c) => c.notNull())
          .addColumn('owner_name', 'text', (c) => c.notNull())
          .addColumn('created_at', 'bigint', (c) => c.notNull())
          .execute()
        await db.schema
          .createTable('federation_chats')
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('fed_id', 'text', (c) => c.notNull())
          .addColumn('title', 'text', (c) => c.notNull())
          .addColumn('joined_at', 'bigint', (c) => c.notNull())
          .addPrimaryKeyConstraint('federation_chats_pk', ['bot_id', 'chat_id'])
          .execute()
        await db.schema.createIndex('federation_chats_fed').on('federation_chats').column('fed_id').execute()
        await db.schema
          .createTable('federation_admins')
          .addColumn('fed_id', 'text', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('name', 'text', (c) => c.notNull())
          .addPrimaryKeyConstraint('federation_admins_pk', ['fed_id', 'user_id'])
          .execute()
        await db.schema
          .createTable('federation_bans')
          .addColumn('fed_id', 'text', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('name', 'text', (c) => c.notNull())
          .addColumn('reason', 'text', (c) => c.notNull())
          .addColumn('by_id', 'bigint', (c) => c.notNull())
          .addColumn('created_at', 'bigint', (c) => c.notNull())
          .addPrimaryKeyConstraint('federation_bans_pk', ['fed_id', 'user_id'])
          .execute()
        await db.schema.createIndex('federation_bans_user').on('federation_bans').column('user_id').execute()
      },
    },
  },

  locales: {
    'zh-CN': {
      privateOnly: '请在私聊中使用这个命令',
      groupOnly: '请在群里使用这个命令',
      newUsage: '用法：/newfed <联盟名称>',
      tooMany: '你最多可以创建 {max} 个联盟',
      created: '✅ 已创建联盟「{name}」\nID：<code>{id}</code>\n\n在要加入的群里由群主发送 /joinfed {id}',
      notFound: '没有找到联盟 {id}',
      notOwner: '只有联盟创建者可以这样做',
      delConfirm: '确定要删除联盟「{name}」吗？所有群会退出联盟，封禁记录会被清空（已执行的封禁不会撤销）。',
      delButton: '确认删除',
      deleted: '联盟「{name}」已删除',
      creatorOnly: '只有群主可以让群加入或退出联盟',
      joinUsage: '用法：/joinfed <联盟 ID>',
      alreadyIn: '这个群已经在联盟「{name}」里了，先用 /leavefed 退出',
      joined: '✅ 本群已加入联盟「{name}」，联盟封禁会在本群生效。',
      notInFed: '这个群还没有加入任何联盟',
      left: '本群已退出联盟「{name}」',
      info: '🛡 联盟「{name}」\nID：<code>{id}</code>\n创建者：{owner}\n成员群：{chats} 个\n联盟管理员：{admins} 人\n封禁：{bans} 人',
      noTarget: '请回复要操作的成员的消息，或在命令后填写用户 ID',
      notFedAdmin: '只有联盟「{name}」的创建者或管理员可以这样做',
      promoted: '{user} 已成为联盟「{name}」的管理员',
      alreadyAdmin: '{user} 已经是联盟管理员了',
      adminLimit: '联盟管理员最多 {max} 人',
      demoted: '{user} 不再是联盟管理员',
      notAdmin: '{user} 不是联盟管理员',
      admins: '联盟「{name}」的管理员：\n• {owner}（创建者）',
      adminItem: '• {user}',
      cannotBanAdmin: '不能封禁联盟创建者或管理员',
      cannotBanSelf: '不能对我自己执行这个操作',
      banned: '⛔ {user} 已被联盟「{name}」封禁\n原因：{reason}\n已在 {done}/{total} 个群生效',
      banUpdated: '已更新 {user} 的封禁原因：{reason}',
      noReason: '未填写',
      unbanned: '✅ {user} 已被联盟「{name}」解除封禁（{done}/{total} 个群）',
      notBanned: '{user} 没有被联盟「{name}」封禁',
      checkBanned: '⛔ {user} 已被联盟「{name}」封禁\n原因：{reason}\n时间：{time}',
      checkClean: '✅ {user} 没有被联盟「{name}」封禁',
      myBans: '你被以下联盟封禁：',
      myBanItem: '• 「{name}」<code>{id}</code>：{reason}',
      myBansHint: '\n如需申诉，请发送 /appeal <联盟 ID> <申诉理由>',
      myBansEmpty: '你没有被任何联盟封禁',
      appealUsage: '用法：/appeal <联盟 ID> <申诉理由>',
      appealNotBanned: '你没有被这个联盟封禁',
      appealCooldown: '你最近已经申诉过了，请 24 小时后再试',
      appealSent: '申诉已发送给联盟创建者，请耐心等待。',
      appealFailed: '申诉发送失败：联盟创建者还没有私聊过我。',
      appealToOwner:
        '📨 联盟「{name}」收到申诉\n用户：{user}（<code>{userId}</code>）\n封禁原因：{reason}\n\n申诉理由：\n{text}',
      appealAccept: '解除封禁',
      appealReject: '驳回',
      appealAccepted: '✅ 已解除封禁（{done}/{total} 个群）',
      appealRejected: '已驳回',
      appealHandled: '这条申诉已经处理过了',
      appealAcceptedUser: '你在联盟「{name}」的申诉已通过，封禁已解除。',
      appealRejectedUser: '你在联盟「{name}」的申诉被驳回。',
      autoBanned: '⛔ {user} 已被联盟「{name}」封禁，已自动移出。',
    },
    en: {
      privateOnly: 'Use this command in a private chat',
      groupOnly: 'Use this command in a group',
      newUsage: 'Usage: /newfed <federation name>',
      tooMany: 'You can create at most {max} federations',
      created:
        '✅ Created federation “{name}”\nID: <code>{id}</code>\n\nTo join, the group owner sends /joinfed {id} in the group',
      notFound: 'Federation {id} not found',
      notOwner: 'Only the federation owner can do this',
      delConfirm:
        'Delete federation “{name}”? All groups will leave it and its ban list will be cleared (existing bans stay in place).',
      delButton: 'Delete',
      deleted: 'Federation “{name}” deleted',
      creatorOnly: 'Only the group owner can join or leave a federation',
      joinUsage: 'Usage: /joinfed <federation ID>',
      alreadyIn: 'This group is already in federation “{name}”. Use /leavefed first',
      joined: '✅ This group joined federation “{name}”. Federation bans now apply here.',
      notInFed: 'This group is not in a federation',
      left: 'This group left federation “{name}”',
      info: '🛡 Federation “{name}”\nID: <code>{id}</code>\nOwner: {owner}\nGroups: {chats}\nAdmins: {admins}\nBanned: {bans}',
      noTarget: 'Reply to the member’s message or put their user ID after the command',
      notFedAdmin: 'Only the owner or an admin of federation “{name}” can do this',
      promoted: '{user} is now an admin of federation “{name}”',
      alreadyAdmin: '{user} is already a federation admin',
      adminLimit: 'A federation can have at most {max} admins',
      demoted: '{user} is no longer a federation admin',
      notAdmin: '{user} is not a federation admin',
      admins: 'Admins of federation “{name}”:\n• {owner} (owner)',
      adminItem: '• {user}',
      cannotBanAdmin: 'You cannot ban the federation owner or an admin',
      cannotBanSelf: 'I cannot do that to myself',
      banned:
        '⛔ {user} was banned by federation “{name}”\nReason: {reason}\nApplied in {done}/{total} groups',
      banUpdated: 'Updated the ban reason for {user}: {reason}',
      noReason: 'none given',
      unbanned: '✅ {user} was unbanned by federation “{name}” ({done}/{total} groups)',
      notBanned: '{user} is not banned by federation “{name}”',
      checkBanned: '⛔ {user} is banned by federation “{name}”\nReason: {reason}\nSince: {time}',
      checkClean: '✅ {user} is not banned by federation “{name}”',
      myBans: 'You are banned by these federations:',
      myBanItem: '• “{name}” <code>{id}</code>: {reason}',
      myBansHint: '\nTo appeal, send /appeal <federation ID> <reason>',
      myBansEmpty: 'You are not banned by any federation',
      appealUsage: 'Usage: /appeal <federation ID> <reason>',
      appealNotBanned: 'You are not banned by this federation',
      appealCooldown: 'You appealed recently. Please try again in 24 hours',
      appealSent: 'Your appeal was sent to the federation owner.',
      appealFailed: 'Could not send the appeal: the federation owner has not started a chat with me.',
      appealToOwner:
        '📨 Appeal for federation “{name}”\nUser: {user} (<code>{userId}</code>)\nBan reason: {reason}\n\nAppeal:\n{text}',
      appealAccept: 'Unban',
      appealReject: 'Reject',
      appealAccepted: '✅ Unbanned ({done}/{total} groups)',
      appealRejected: 'Rejected',
      appealHandled: 'This appeal was already handled',
      appealAcceptedUser: 'Your appeal to federation “{name}” was accepted and the ban lifted.',
      appealRejectedUser: 'Your appeal to federation “{name}” was rejected.',
      autoBanned: '⛔ {user} is banned by federation “{name}” and was removed.',
    },
  },

  setup({
    botId,
    api,
    command,
    composer,
    config,
    events,
    kv,
    db: getDb,
    i18n,
    now,
    logger,
    isEnabled,
    plugin,
    dataView,
  }) {
    const db = getDb<Tables>()
    /** chatId:userId → 到期时间；在缓存期内认为这个人没被封禁 */
    const clean = new Map<string, number>()
    const forget = (userId: number) => {
      for (const key of clean.keys()) if (key.endsWith(`:${userId}`)) clean.delete(key)
    }

    const getFed = (id: string) =>
      db
        .selectFrom('federation_feds')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('id', '=', id)
        .executeTakeFirst()

    const fedOfChat = async (chatId: number) => {
      const row = await db
        .selectFrom('federation_chats')
        .innerJoin('federation_feds', 'federation_feds.id', 'federation_chats.fed_id')
        .selectAll('federation_feds')
        .where('federation_chats.bot_id', '=', botId)
        .where('federation_chats.chat_id', '=', chatId)
        .executeTakeFirst()
      return row as Fed | undefined
    }

    const chatsOf = (fedId: string) =>
      db
        .selectFrom('federation_chats')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('fed_id', '=', fedId)
        .execute()

    const isFedAdmin = async (fed: Fed, userId: number) => {
      if (Number(fed.owner_id) === userId) return true
      const row = await db
        .selectFrom('federation_admins')
        .select('user_id')
        .where('fed_id', '=', fed.id)
        .where('user_id', '=', userId)
        .executeTakeFirst()
      return row !== undefined
    }

    const getBan = (fedId: string, userId: number) =>
      db
        .selectFrom('federation_bans')
        .selectAll()
        .where('fed_id', '=', fedId)
        .where('user_id', '=', userId)
        .executeTakeFirst()

    const emit = (
      action: 'ban' | 'unban',
      chat: { chat_id: number; title: string },
      fed: Fed,
      target: { id: number; name: string },
      by: { id: number; name: string } | null,
      reason?: string,
    ) =>
      events.emit(MODERATION_EVENT, {
        action,
        chatId: Number(chat.chat_id),
        chatTitle: chat.title,
        target,
        by,
        source: plugin.id,
        reason: reason ? `[${fed.name}] ${reason}` : `[${fed.name}]`,
        duration: null,
      } satisfies ModerationEvent)

    /** 在联盟所有群里封禁（或解封），返回成功的群数和总群数 */
    const applyAll = async (
      fed: Fed,
      action: 'ban' | 'unban',
      target: { id: number; name: string },
      by: { id: number; name: string } | null,
      reason?: string,
      /** 已经在这个群执行过了（同步普通封禁时），只计数不重复调用 */
      except?: number,
    ) => {
      const chats = await chatsOf(fed.id)
      let done = 0
      for (const chat of chats) {
        const chatId = Number(chat.chat_id)
        if (chatId === except) {
          done++
          continue
        }
        if (!(await isEnabled(chatId))) continue
        try {
          if (action === 'ban') await api.banChatMember(chatId, target.id)
          else await api.unbanChatMember(chatId, target.id, { only_if_banned: true })
          done++
          await emit(action, chat, fed, target, by, reason)
        } catch (err) {
          logger.warn(`联盟 ${fed.id} 在群 ${chatId} ${action} ${target.id} 失败`, err)
        }
      }
      return { done, total: chats.length }
    }

    const ban = async (
      fed: Fed,
      target: { id: number; name: string },
      by: { id: number; name: string },
      reason: string,
      except?: number,
    ) => {
      const existing = await getBan(fed.id, target.id)
      // 用 ID 指定目标时拿不到名字，沿用之前记录的
      const name = existing && target.name === String(target.id) ? existing.name : target.name
      const row = { name, reason, by_id: by.id, created_at: existing?.created_at ?? now() }
      await db
        .insertInto('federation_bans')
        .values({ fed_id: fed.id, user_id: target.id, ...row })
        .onConflict((oc) => oc.columns(['fed_id', 'user_id']).doUpdateSet(row))
        .execute()
      forget(target.id)
      if (existing) return { updated: true as const, name }
      return {
        updated: false as const,
        name,
        ...(await applyAll(fed, 'ban', { id: target.id, name }, by, reason, except)),
      }
    }

    const unban = async (
      fed: Fed,
      target: { id: number; name: string },
      by: { id: number; name: string } | null,
      except?: number,
    ) => {
      const result = await db
        .deleteFrom('federation_bans')
        .where('fed_id', '=', fed.id)
        .where('user_id', '=', target.id)
        .executeTakeFirst()
      if (Number(result.numDeletedRows) === 0) return undefined
      return applyAll(fed, 'unban', target, by, undefined, except)
    }

    dataView({
      id: 'bans',
      title: '联盟封禁',
      columns: [
        { key: 'user', label: '用户' },
        { key: 'reason', label: '原因' },
        { key: 'by', label: '操作人' },
        { key: 'at', label: '时间', type: 'time' },
      ],
      async list(chatId, { offset, limit, query }) {
        const fed = await fedOfChat(chatId)
        if (!fed) return { items: [], total: 0 }
        let q = db.selectFrom('federation_bans').where('fed_id', '=', fed.id)
        const text = query?.trim()
        if (text) {
          const id = /^\d+$/.test(text) ? Number(text) : null
          q = q.where((eb) =>
            id === null
              ? eb('name', 'like', `%${text}%`)
              : eb.or([eb('user_id', '=', id), eb('name', 'like', `%${text}%`)]),
          )
        }
        const { count } = await q
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .executeTakeFirstOrThrow()
        const rows = await q.selectAll().orderBy('created_at', 'desc').offset(offset).limit(limit).execute()
        const admins = new Map<number, string>([[Number(fed.owner_id), fed.owner_name]])
        for (const a of await db
          .selectFrom('federation_admins')
          .selectAll()
          .where('fed_id', '=', fed.id)
          .execute()) {
          admins.set(Number(a.user_id), a.name)
        }
        return {
          total: Number(count),
          items: rows.map((r) => ({
            key: String(r.user_id),
            values: {
              user: `${r.name}（${r.user_id}）`,
              reason: r.reason || null,
              by: admins.get(Number(r.by_id)) ?? String(r.by_id),
              at: Number(r.created_at),
            },
          })),
        }
      },
      async remove(chatId, key, by) {
        const fed = await fedOfChat(chatId)
        if (!fed || !/^\d+$/.test(key)) return false
        if (!(await isFedAdmin(fed, by.id)))
          throw new DataViewError('只有联盟创建者和联盟管理员可以解除联盟封禁')
        const existing = await getBan(fed.id, Number(key))
        if (!existing) return false
        return (await unban(fed, { id: Number(key), name: existing.name }, by)) !== undefined
      },
      removeConfirm: '解除封禁会在联盟的所有群生效',
    })

    /** 群里的联盟命令共用：必须在群里、群在联盟中；requireAdmin 时还要求是联盟管理员 */
    const groupFed = async (ctx: MeijijiContext, requireAdmin: boolean): Promise<Fed | undefined> => {
      if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') {
        await ctx.reply(i18n.t(ctx, 'groupOnly'))
        return undefined
      }
      const fed = await fedOfChat(ctx.chat.id)
      if (!fed) {
        await ctx.reply(i18n.t(ctx, 'notInFed'))
        return undefined
      }
      if (requireAdmin && !(await isFedAdmin(fed, ctx.from?.id ?? 0))) {
        await ctx.reply(i18n.t(ctx, 'notFedAdmin', { name: fed.name }))
        return undefined
      }
      return fed
    }

    const by = (ctx: MeijijiContext) => ({
      id: ctx.from?.id ?? 0,
      name: ctx.from ? displayName(ctx.from) : '',
    })

    /* ---------------- 联盟管理 ---------------- */

    command('newfed', { description: '创建联盟（私聊）' }, async (ctx) => {
      if (ctx.chat.type !== 'private') return ctx.reply(i18n.t(ctx, 'privateOnly'))
      const name = ctx.match.trim().slice(0, 64)
      if (!name) return ctx.reply(i18n.t(ctx, 'newUsage'))
      const owned = await db
        .selectFrom('federation_feds')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('bot_id', '=', botId)
        .where('owner_id', '=', ctx.from?.id ?? 0)
        .executeTakeFirst()
      if (Number(owned?.n ?? 0) >= MAX_FEDS_PER_OWNER)
        return ctx.reply(i18n.t(ctx, 'tooMany', { max: MAX_FEDS_PER_OWNER }))
      const id = randomBytes(6).toString('hex')
      await db
        .insertInto('federation_feds')
        .values({
          id,
          bot_id: botId,
          name,
          owner_id: by(ctx).id,
          owner_name: by(ctx).name,
          created_at: now(),
        })
        .execute()
      return ctx.reply(i18n.t(ctx, 'created', { name: escapeHtml(name), id }), { parse_mode: 'HTML' })
    })

    command('delfed', { description: '删除联盟（私聊，仅创建者）' }, async (ctx) => {
      if (ctx.chat.type !== 'private') return ctx.reply(i18n.t(ctx, 'privateOnly'))
      const id = ctx.match.trim().toLowerCase()
      const fed = FED_ID.test(id) ? await getFed(id) : undefined
      if (!fed) return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      if (Number(fed.owner_id) !== ctx.from?.id) return ctx.reply(i18n.t(ctx, 'notOwner'))
      return ctx.reply(i18n.t(ctx, 'delConfirm', { name: fed.name }), {
        reply_markup: new InlineKeyboard().text(i18n.t(ctx, 'delButton'), `fed:del:${fed.id}`),
      })
    })

    composer.callbackQuery(/^fed:del:([0-9a-f]{12})$/, async (ctx) => {
      const fed = await getFed(ctx.match[1] as string)
      if (!fed || Number(fed.owner_id) !== ctx.from.id) {
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'notOwner'), show_alert: true })
      }
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('federation_bans').where('fed_id', '=', fed.id).execute()
        await trx.deleteFrom('federation_admins').where('fed_id', '=', fed.id).execute()
        await trx.deleteFrom('federation_chats').where('fed_id', '=', fed.id).execute()
        await trx.deleteFrom('federation_feds').where('id', '=', fed.id).execute()
      })
      clean.clear()
      await ctx.answerCallbackQuery()
      await ctx.editMessageText(i18n.t(ctx, 'deleted', { name: fed.name })).catch(() => {})
    })

    command('joinfed', { description: '让本群加入联盟（群主）' }, async (ctx) => {
      if (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')
        return ctx.reply(i18n.t(ctx, 'groupOnly'))
      if (!(await ctx.meijiji.hasRole('creator'))) return ctx.reply(i18n.t(ctx, 'creatorOnly'))
      const id = ctx.match.trim().toLowerCase()
      if (!id) return ctx.reply(i18n.t(ctx, 'joinUsage'))
      const fed = FED_ID.test(id) ? await getFed(id) : undefined
      if (!fed) return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      const current = await fedOfChat(ctx.chat.id)
      if (current) return ctx.reply(i18n.t(ctx, 'alreadyIn', { name: current.name }))
      await db
        .insertInto('federation_chats')
        .values({
          bot_id: botId,
          chat_id: ctx.chat.id,
          fed_id: fed.id,
          title: ctx.chat.title,
          joined_at: now(),
        })
        .execute()
      clean.clear()
      return ctx.reply(i18n.t(ctx, 'joined', { name: fed.name }))
    })

    command('leavefed', { description: '让本群退出联盟（群主）' }, async (ctx) => {
      if (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')
        return ctx.reply(i18n.t(ctx, 'groupOnly'))
      if (!(await ctx.meijiji.hasRole('creator'))) return ctx.reply(i18n.t(ctx, 'creatorOnly'))
      const fed = await fedOfChat(ctx.chat.id)
      if (!fed) return ctx.reply(i18n.t(ctx, 'notInFed'))
      await db
        .deleteFrom('federation_chats')
        .where('bot_id', '=', botId)
        .where('chat_id', '=', ctx.chat.id)
        .execute()
      return ctx.reply(i18n.t(ctx, 'left', { name: fed.name }))
    })

    command('fedinfo', { description: '查看联盟信息' }, async (ctx) => {
      const id = ctx.match.trim().toLowerCase()
      let fed: Fed | undefined
      if (id) {
        fed = FED_ID.test(id) ? await getFed(id) : undefined
        if (!fed) return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      } else {
        fed = await groupFed(ctx, false)
        if (!fed) return
      }
      const count = async (table: 'federation_admins' | 'federation_bans') =>
        Number(
          (
            await db
              .selectFrom(table)
              .select((eb) => eb.fn.countAll().as('n'))
              .where('fed_id', '=', fed.id)
              .executeTakeFirst()
          )?.n ?? 0,
        )
      return ctx.reply(
        i18n.t(ctx, 'info', {
          name: escapeHtml(fed.name),
          id: fed.id,
          owner: escapeHtml(fed.owner_name),
          chats: (await chatsOf(fed.id)).length,
          admins: await count('federation_admins'),
          bans: await count('federation_bans'),
        }),
        { parse_mode: 'HTML' },
      )
    })

    /* ---------------- 联盟管理员 ---------------- */

    command('fpromote', { description: '设为联盟管理员（联盟创建者）' }, async (ctx) => {
      const fed = await groupFed(ctx, false)
      if (!fed) return
      if (Number(fed.owner_id) !== ctx.from?.id) return ctx.reply(i18n.t(ctx, 'notOwner'))
      const { target } = parseTarget(ctx, ctx.match)
      if (!target || target.isBot) return ctx.reply(i18n.t(ctx, 'noTarget'))
      if (await isFedAdmin(fed, target.id))
        return ctx.reply(i18n.t(ctx, 'alreadyAdmin', { user: target.name }))
      const admins = await db
        .selectFrom('federation_admins')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('fed_id', '=', fed.id)
        .executeTakeFirst()
      if (Number(admins?.n ?? 0) >= MAX_ADMINS)
        return ctx.reply(i18n.t(ctx, 'adminLimit', { max: MAX_ADMINS }))
      await db
        .insertInto('federation_admins')
        .values({ fed_id: fed.id, user_id: target.id, name: target.name })
        .execute()
      return ctx.reply(i18n.t(ctx, 'promoted', { user: target.name, name: fed.name }))
    })

    command('fdemote', { description: '取消联盟管理员（联盟创建者）' }, async (ctx) => {
      const fed = await groupFed(ctx, false)
      if (!fed) return
      if (Number(fed.owner_id) !== ctx.from?.id) return ctx.reply(i18n.t(ctx, 'notOwner'))
      const { target } = parseTarget(ctx, ctx.match)
      if (!target) return ctx.reply(i18n.t(ctx, 'noTarget'))
      const result = await db
        .deleteFrom('federation_admins')
        .where('fed_id', '=', fed.id)
        .where('user_id', '=', target.id)
        .executeTakeFirst()
      const key = Number(result.numDeletedRows) > 0 ? 'demoted' : 'notAdmin'
      return ctx.reply(i18n.t(ctx, key, { user: target.name }))
    })

    command('fadmins', { description: '查看联盟管理员' }, async (ctx) => {
      const fed = await groupFed(ctx, false)
      if (!fed) return
      const admins = await db
        .selectFrom('federation_admins')
        .selectAll()
        .where('fed_id', '=', fed.id)
        .execute()
      const lines = [i18n.t(ctx, 'admins', { name: fed.name, owner: fed.owner_name })]
      for (const a of admins) lines.push(i18n.t(ctx, 'adminItem', { user: a.name }))
      return ctx.reply(lines.join('\n'))
    })

    /* ---------------- 封禁 ---------------- */

    command('fban', { description: '联盟封禁：在所有成员群封禁（联盟管理员）' }, async (ctx) => {
      const fed = await groupFed(ctx, true)
      if (!fed) return
      const { target, rest } = parseTarget(ctx, ctx.match)
      if (!target) return ctx.reply(i18n.t(ctx, 'noTarget'))
      if (target.id === ctx.me.id) return ctx.reply(i18n.t(ctx, 'cannotBanSelf'))
      if (await isFedAdmin(fed, target.id)) return ctx.reply(i18n.t(ctx, 'cannotBanAdmin'))
      const reason = rest.slice(0, 300)
      const shown = reason || i18n.t(ctx, 'noReason')
      const result = await ban(fed, target, by(ctx), reason)
      if (result.updated) return ctx.reply(i18n.t(ctx, 'banUpdated', { user: result.name, reason: shown }))
      return ctx.reply(
        i18n.t(ctx, 'banned', {
          user: result.name,
          name: fed.name,
          reason: shown,
          done: result.done,
          total: result.total,
        }),
      )
    })

    command('funban', { description: '解除联盟封禁（联盟管理员）' }, async (ctx) => {
      const fed = await groupFed(ctx, true)
      if (!fed) return
      const { target } = parseTarget(ctx, ctx.match)
      if (!target) return ctx.reply(i18n.t(ctx, 'noTarget'))
      const existing = await getBan(fed.id, target.id)
      const name = existing?.name ?? target.name
      const result = await unban(fed, { id: target.id, name }, by(ctx))
      if (!result) return ctx.reply(i18n.t(ctx, 'notBanned', { user: name, name: fed.name }))
      return ctx.reply(i18n.t(ctx, 'unbanned', { user: name, name: fed.name, ...result }))
    })

    command('fedcheck', { description: '查询联盟封禁状态' }, async (ctx) => {
      if (ctx.chat.type === 'private') {
        const bans = await db
          .selectFrom('federation_bans')
          .innerJoin('federation_feds', 'federation_feds.id', 'federation_bans.fed_id')
          .select(['federation_feds.id', 'federation_feds.name', 'federation_bans.reason'])
          .where('federation_feds.bot_id', '=', botId)
          .where('federation_bans.user_id', '=', ctx.from?.id ?? 0)
          .execute()
        if (bans.length === 0) return ctx.reply(i18n.t(ctx, 'myBansEmpty'))
        const lines = [i18n.t(ctx, 'myBans')]
        for (const b of bans) {
          lines.push(
            i18n.t(ctx, 'myBanItem', {
              name: escapeHtml(b.name),
              id: b.id,
              reason: escapeHtml(b.reason || i18n.t(ctx, 'noReason')),
            }),
          )
        }
        lines.push(i18n.t(ctx, 'myBansHint'))
        return ctx.reply(lines.join('\n'), { parse_mode: 'HTML' })
      }
      const fed = await groupFed(ctx, false)
      if (!fed) return
      const parsed = parseTarget(ctx, ctx.match).target
      const target = parsed ?? (ctx.from ? { id: ctx.from.id, name: displayName(ctx.from) } : null)
      if (!target) return ctx.reply(i18n.t(ctx, 'noTarget'))
      const b = await getBan(fed.id, target.id)
      if (!b) return ctx.reply(i18n.t(ctx, 'checkClean', { user: target.name, name: fed.name }))
      return ctx.reply(
        i18n.t(ctx, 'checkBanned', {
          user: b.name,
          name: fed.name,
          reason: b.reason || i18n.t(ctx, 'noReason'),
          time: `${new Date(Number(b.created_at)).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        }),
      )
    })

    /* ---------------- 申诉 ---------------- */

    command('appeal', { description: '向联盟申诉（私聊）' }, async (ctx) => {
      if (ctx.chat.type !== 'private') return ctx.reply(i18n.t(ctx, 'privateOnly'))
      const [idText = '', ...rest] = ctx.match.trim().split(/\s+/)
      const id = idText.toLowerCase()
      const text = rest.join(' ').trim().slice(0, 1000)
      if (!FED_ID.test(id) || !text) return ctx.reply(i18n.t(ctx, 'appealUsage'))
      const fed = await getFed(id)
      if (!fed) return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      const userId = ctx.from?.id ?? 0
      const b = await getBan(fed.id, userId)
      if (!b) return ctx.reply(i18n.t(ctx, 'appealNotBanned'))
      const store = kv.user(userId)
      if (await store.get(`appeal:${fed.id}`)) return ctx.reply(i18n.t(ctx, 'appealCooldown'))

      const ownerLocale = await i18n.chatLocale(Number(fed.owner_id))
      try {
        await ctx.api.sendMessage(
          Number(fed.owner_id),
          i18n.t(ownerLocale, 'appealToOwner', {
            name: escapeHtml(fed.name),
            user: escapeHtml(by(ctx).name),
            userId,
            reason: escapeHtml(b.reason || i18n.t(ownerLocale, 'noReason')),
            text: escapeHtml(text),
          }),
          {
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard()
              .text(i18n.t(ownerLocale, 'appealAccept'), `fed:ua:${fed.id}:${userId}`)
              .text(i18n.t(ownerLocale, 'appealReject'), `fed:rj:${fed.id}:${userId}`),
          },
        )
      } catch (err) {
        logger.warn(`把申诉发给联盟 ${fed.id} 的创建者失败`, err)
        return ctx.reply(i18n.t(ctx, 'appealFailed'))
      }
      await store.set(`appeal:${fed.id}`, true, { ttl: APPEAL_COOLDOWN_MS })
      return ctx.reply(i18n.t(ctx, 'appealSent'))
    })

    composer.callbackQuery(/^fed:(ua|rj):([0-9a-f]{12}):(\d{1,15})$/, async (ctx) => {
      const [, op, fedId, userText] = ctx.match
      const fed = await getFed(fedId as string)
      if (!fed || !(await isFedAdmin(fed, ctx.from.id))) {
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'notOwner'), show_alert: true })
      }
      const userId = Number(userText)
      const b = await getBan(fed.id, userId)
      if (!b) {
        await ctx.answerCallbackQuery({ text: i18n.t(ctx, 'appealHandled') })
        return ctx.editMessageReplyMarkup().catch(() => {})
      }
      const userLocale = await i18n.chatLocale(userId)
      let status: string
      if (op === 'ua') {
        const result = await unban(fed, { id: userId, name: b.name }, by(ctx))
        status = i18n.t(ctx, 'appealAccepted', { done: result?.done ?? 0, total: result?.total ?? 0 })
        await ctx.api
          .sendMessage(userId, i18n.t(userLocale, 'appealAcceptedUser', { name: fed.name }))
          .catch(() => {})
      } else {
        status = i18n.t(ctx, 'appealRejected')
        await ctx.api
          .sendMessage(userId, i18n.t(userLocale, 'appealRejectedUser', { name: fed.name }))
          .catch(() => {})
      }
      await ctx.answerCallbackQuery({ text: status })
      const original =
        ctx.callbackQuery.message && 'text' in ctx.callbackQuery.message ? ctx.callbackQuery.message.text : ''
      await ctx.editMessageText(`${original ?? ''}\n\n${status}`).catch(() => {})
    })

    /* ---------------- 自动执行：被封禁的人进群或发言 ---------------- */

    const enforce = async (
      ctx: MeijijiContext,
      users: Array<{ id: number; name: string; isBot: boolean }>,
    ) => {
      const chat = ctx.chat
      if (!chat || (chat.type !== 'group' && chat.type !== 'supergroup')) return false
      const pending = users.filter((u) => !u.isBot && (clean.get(`${chat.id}:${u.id}`) ?? 0) <= now())
      if (pending.length === 0) return false
      const fed = await fedOfChat(chat.id)
      let acted = false
      for (const u of pending) {
        const b: Ban | undefined = fed ? await getBan(fed.id, u.id) : undefined
        if (!fed || !b) {
          clean.set(`${chat.id}:${u.id}`, now() + CLEAN_CACHE_MS)
          continue
        }
        try {
          await ctx.api.banChatMember(chat.id, u.id)
          acted = true
          await emit(
            'ban',
            { chat_id: chat.id, title: chat.title },
            fed,
            { id: u.id, name: u.name },
            null,
            b.reason,
          )
          const { notify } = await config.get(chat.id)
          if (notify) await ctx.reply(i18n.t(ctx, 'autoBanned', { user: u.name, name: fed.name }))
        } catch (err) {
          logger.warn(`自动执行联盟封禁失败（群 ${chat.id}，用户 ${u.id}）`, err)
        }
      }
      if (clean.size > 50_000) clean.clear()
      return acted
    }

    composer.on('message:new_chat_members', async (ctx, next) => {
      const users = ctx.message.new_chat_members.map((u) => ({
        id: u.id,
        name: displayName(u),
        isBot: u.is_bot,
      }))
      if (await enforce(ctx, users)) return
      return next()
    })

    composer.on('message', async (ctx, next) => {
      const from = ctx.from
      if (
        from &&
        !ctx.message.sender_chat &&
        (await enforce(ctx, [{ id: from.id, name: displayName(from), isBot: from.is_bot }]))
      ) {
        await ctx.deleteMessage().catch(() => {})
        return
      }
      return next()
    })

    /* ---------------- 同步普通的封禁命令 ---------------- */

    events.on<ModerationEvent>(MODERATION_EVENT, async (e) => {
      if (e.source === plugin.id || !e.by) return
      if (e.action !== 'ban' && e.action !== 'unban') return
      if (e.action === 'ban' && e.duration) return // 临时封禁不同步
      const fed = await fedOfChat(e.chatId)
      if (!fed || !(await isEnabled(e.chatId))) return
      if (!(await config.get(e.chatId)).syncModeration) return
      if (!(await isFedAdmin(fed, e.by.id))) return
      if (e.action === 'ban') {
        if (await isFedAdmin(fed, e.target.id)) return
        if (await getBan(fed.id, e.target.id)) return
        await ban(fed, e.target, e.by, e.reason ?? '', e.chatId)
        logger.info(`同步 ${e.source} 的封禁到联盟 ${fed.id}：${e.target.id}`)
      } else {
        await unban(fed, e.target, e.by, e.chatId)
      }
    })
  },
})
