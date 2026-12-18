'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  Client,
  GatewayIntentBits,
  MessageFlags,
  Partials,
} = require('discord.js');
const config = require('./config');
const { HELP, TOOLS, parseCommand, resolveInputChoice } = require('./commands');
const { createDevMode } = require('./dev-mode');
const { fetchReplySource } = require('./reply-source');
const { extractFromHar, listUrls } = require('./har-capture');
const { downloadFromUrl, fetchRobloxUrl, validateFilename } = require('./download');
const { runTool, paths } = require('./tools');
const { dumpEnvironment } = require('./dumper');
const { detectStatic } = require('./detect');
const { runDecomplier } = require('./decomplier-pipeline');
const { startHealthServer } = require('./health');
const { startReadinessWatchdog, trackDiscordReadiness } = require('./watchdog');
const { deploymentInfo } = require('./deployment-info');
const { createJobQueue } = require('./job-queue');
const { createDeletedAttachmentMonitor } = require('./deleted-attachment-monitor');
const { createAntiRaid } = require('./anti-raid');
const { createGuildSetup } = require('./guild-setup');
const { createGuildDecorator } = require('./guild-decorate');
const { suggestionFor } = require('./command-suggest');
const { startDeploymentAnnouncements, announceDeployment } = require('./updates');
const { createStageReporter } = require('./progress');
const { syncEmojiMap, watchEmojiChanges } = require('./emoji-autosync');
const { getUserLanguage, setUserLanguage } = require('./database');
const { createAccessStore, parseAccessCommand } = require('./access-control');
const accessStore = createAccessStore();
const devMode = createDevMode();
const attachmentMonitor = createDeletedAttachmentMonitor({guildId:config.guildId, userId:config.monitoredUserId,
  isEnabled: () => accessStore.isMonitorEnabled()});
const { textMessage } = require('./v2');
const { caseMessage, caseId } = require('./case-card');
const { card, cardMessage, setCardBrand, fact: cardFact, block: cardBlock, fitV2 } = require('./card');
const { blocksJob, createHostileScreen } = require('./hostile-screen');
const { createCooldownStore } = require('./cooldown');
const { createAbuseGuard, createAbuseDetector } = require('./abuse-guard');
const { buildStatusReport, measurePing, formatDuration } = require('./self-status');
const scriptHost = require('./script-host');
const { t, DEFAULT_LANGUAGE, isSupportedLanguage } = require('./i18n');
const { parseEmojiArgs, runEmojiCommand } = require('./emoji-command');
const {
  IS_COMPONENTS_V2,
  buildProcessingContainer,
  buildDumpIdentityContainer,
  DUMP_IDENTITIES,
  buildPingContainer,
  buildStatusContainer,
  buildResultContainer,
  buildEmojiContainer,
  buildErrorContainer,
  buildSuggestionContainer,
  buildSuggestionOutcomeContainer,
  buildDetectionContainer,
  buildObfuscatorSelectionContainer,
  buildMethodContainer,
  buildDumperContainer,
  buildHelpContainer,
  buildSupportContainer,
  buildLanguageConfirmationContainer,
  buildLanguageInvalidContainer,
} = require('./components');

const activeUsers = new Set();
const resolvingUsers = new Set();
const lastStarted = new Map();
const pendingSelections = new Map();
const SELECTION_INPUT = Symbol('selectionInput');
const LURAPH_SELECTABLE_VERSIONS = Object.freeze(['14.7', '14.8', '15.0']);
const isLuraphVersionSelectable = (detected, version) => detected === version && LURAPH_SELECTABLE_VERSIONS.includes(version);
const MAX_PENDING_SELECTIONS = 8;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;
const jobQueue = createJobQueue({ maxWaiting: config.maxQueuedJobs, timeoutMs: config.queueTimeoutMs });
let stopUpdateRetry = () => {};
let announcementInFlight = null;
function announceOnce(client, guildId) {
  if (!announcementInFlight) {
    announcementInFlight = announceDeployment(client, guildId, undefined, {channelId:config.updatesChannelId})
      .finally(() => { announcementInFlight = null; });
  }
  return announcementInFlight;
}
function requestDeploymentAnnouncement(client) {
  stopUpdateRetry();
  stopUpdateRetry = startDeploymentAnnouncements(client, config.guildId, {
    announce: announceOnce,
    onStatus: status => console.log(`Deployment announcement: ${status}`),
    onError: error => console.error('Deployment announcement failed:', discordErrorCode(error, 'DISCORD_REQUEST_FAILED')),
  });
}
const setup = createGuildSetup({ guildId: config.guildId, ownerId: config.ownerId,
  canStart: () => activeUsers.size === 0 && resolvingUsers.size === 0 && pendingSelections.size === 0,
  onCompleted: async client => requestDeploymentAnnouncement(client) });
// Renames channels and creates roles; it has no delete path at all.
const decorator = createGuildDecorator({ guildId: config.guildId, ownerId: config.ownerId,
  canStart: () => activeUsers.size === 0 && resolvingUsers.size === 0 && !setup.isRunning(),
  onCompleted: async client => requestDeploymentAnnouncement(client) });
const pendingSuggestions = new Map();
const SUGGESTION_TTL_MS = 120000;

// Language command: .leg en
const LEG_COMMAND = /^\.leg(?:\s+(\S+))?$/i;

// Commands that accept code/attachment input (all deobfuscation tools)
const TOOL_COMMANDS = new Set([
  '.luac', '.lbc', '.psu', '.ib2', '.hec', '.irv', '.gof', '.gof14', '.gofenv', '.exf', '.phs', '.azt', '.mnv', '.mnv2', '.eat', '.lus', '.rename', '.names', '.format', '.reconstruct', '.msc', '.ms3', '.ms2', '.clyd', '.lob', '.wrd',
  '.hook', '.dump', '.snv', '.exfenv', '.rbx', '.77', '.77deobf', '.deobf', '.detect', '.decomplier', '.xh', '.lph', '.lurp', '.flc',
  // .25ms and .wyn were both added to commands.js without being registered here,
  // so the router treated them as ordinary chat and never dispatched them.
  '.25ms', '.wyn', '.obsc', '.obs', '.loader',
]);

// Auto-detection order for .deobf: try most common / safest engines first.
// Each entry is [toolKey, detectionRegex] applied to the input source.
const DEOBF_DETECTION = [
  ['hercules', /(?:Obfuscated by|Protected By)\s+Hercules\b|hercules-obfuscator\.xyz|tonumber\(e:sub\(i,\s*i\s*\+\s*1\),\s*16\)/i],
  ['luast', /^\s*--\s*generated by luast v?1\.\d+(?:\.\d+)?(?:\s|$)/im],
  ['ironveil', /ironveil/i],
  ['flc', /obfuscated by\s+Fulcrum|polsec\.net|polsec is a lua whitelisting service/i],
  ['clyde',   /(clyde|stack.vm|_G\["|getfenv\(\)_|loadstring\()/i],
  ['moonsec', /(moonsec|bytecode|__MOONSEC|decompile)/i],
  ['moonsecv2', /(moonsec\s*v?2|v2\.moonsec|moonsecv2)/i],
];

const FAMILY_TO_TOOL = new Map([
  ['IronBrew 2', 'ironbrew2'], ['IronBrew', 'ironbrew2'], ['IronBrew-like', 'ironbrew2'], ['AZT', 'azt'], ['PHS1XO', 'phs1xo'], ['MoonVeil v1.4.5', 'mnv'], ['MoonVeil', 'mnv'], ['MoonVeil 2.x', 'mnv2'], ['MoonVeil 2.x (beta)', 'mnv2'], ['Luraph v14.3', 'luraph'], ['Luraph v14.7', 'luraph'], ['PSU', 'psu'], ['Hercules', 'hercules'], ['Prometheus', 'wearedevs'], ['Prometheus / WeAreDevs', 'wearedevs'], ['25ms', '25ms'],
  ['Luast', 'luast'], ['Goofy', 'goofy'], ['Clyde', 'clyde'], ['MoonSec V2', 'moonsecv2'], ['MoonSec V3', 'moonsec'],
  ['LuaObfuscator', 'luaobfuscator'], ['ExFuscator', 'exfuscator'], ['IronVeil', 'ironveil'], ['77fuscator', 'f77'], ['rbx.lol', 'rbxlol'], ['Obscura', 'obscura'],
  ['Polsec', 'flc'], ['Fulcrum', 'flc'],
]);
// The detector names a specific version when it can prove one ("MoonVeil
// v1.4.5") and the plain family otherwise. `.mnv` reads both: 1.3.1 through
// 1.4.5 through the CLI, and 2.x through its own constants pass.
const engineForFamily = family => (typeof family === 'string' ? FAMILY_TO_TOOL.get(family) || null : null);

const TOOL_COMMAND_FOR_KEY = new Map([
  ['ironbrew2', '.ib2'], ['azt', '.azt'], ['phs1xo', '.phs'], ['mnv', '.mnv'], ['mnv2', '.mnv2'], ['psu', '.psu'], ['rbxlol', '.rbx'], ['hercules', '.hec'], ['luast', '.lus'], ['clyde', '.clyd'],
  ['moonsecv2', '.ms2'], ['moonsec', '.ms3'], ['wearedevs', '.wrd'],
  ['luaobfuscator', '.lob'], ['exfuscator', '.exf'], ['ironveil', '.irv'], ['f77', '.77'], ['goofy', '.gof'], ['eat', '.eat'], ['xhider', '.xh'], ['luraph', '.lph'], ['25ms', '.25ms'], ['snowveil', '.snv'], ['wynfuscate', '.wyn'], ['obscura', '.obs'], ['flc', '.flc'],
]);

function isToolCommand(command) {
  return TOOL_COMMANDS.has(command);
}

function allowed(message) {
  if (message.guildId !== config.guildId) return false;
  if (config.allowedUserIds.size && message.author.id !== config.ownerId && !config.allowedUserIds.has(message.author.id)) return false;
  if (config.allowedGuildIds.size && (!message.guildId || !config.allowedGuildIds.has(message.guildId))) return false;
  return true;
}

// Never log paths or state contents; expose only fixed storage diagnostics.
function accessFailure(error) {
  const code = ['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'ENOENT', 'ENOTDIR', 'EISDIR'].includes(error?.code) ? error.code :
    error instanceof SyntaxError || error?.message === 'Invalid access state' ? 'INVALID_STATE' : 'OTHER';
  console.error(`Access state storage failure: ${code}`);
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return 'Access storage is not writable or readable. Check the data directory or mounted volume permissions.';
  if (['ENOSPC', 'EDQUOT'].includes(code)) return 'Access storage is full. Free space or increase its quota.';
  if (code === 'INVALID_STATE') return 'Access state is invalid. An administrator must restore a valid backup; no changes were made.';
  return 'Access storage is unavailable. Check the bot logs and storage configuration.';
}

// Owner-controlled cooldown; `.cd <seconds>` changes it without a redeploy.
const cooldown = createCooldownStore({ defaultMs: config.userCooldownMs });
function currentCooldownMs() { return cooldown.ms(); }

// Self-protection. The detector decides when repeated behaviour is a violation
// and the guard owns the ladder (5 minutes, 30 minutes, permanent). State is on
// disk so a restart cannot launder a block.
const abuseGuard = createAbuseGuard();
const abuseDetector = createAbuseDetector();
const GUARD_REASON_KEYS = Object.freeze({
  flood: 'guard_reason_flood',
  'invalid-command': 'guard_reason_invalid_command',
  'unsafe-input': 'guard_reason_unsafe_input',
  oversized: 'guard_reason_oversized',
  'hostile-upload': 'guard_reason_hostile_upload',
});

function guardReasonText(reason, lang) {
  const key = GUARD_REASON_KEYS[reason];
  return key ? t(key, lang) : t('guard_reason_unknown', lang);
}

/** The reply an account gets while its block is active: the same card shape. */
function guardBlockedText(state, lang) {
  if (state.permanent) return t('guard_blocked_permanent', lang, { reason: guardReasonText(state.reason, lang) });
  return t('guard_blocked', lang, {
    duration: formatDuration(state.remainingMs),
    strike: state.strike || 1,
    reason: guardReasonText(state.reason, lang),
  });
}

function guardBlockedNotice(state, message, lang) {
  const userId = state?.userId || message?.author?.id || '';
  const permanent = Boolean(state?.permanent);
  const strike = state?.strike || 1;
  const body = permanent
    ? t('guard_blocked_permanent', lang, { reason: guardReasonText(state?.reason, lang) })
    : t('guard_blocked', lang, {
      duration: formatDuration(state?.remainingMs),
      strike,
      reason: guardReasonText(state?.reason, lang),
    });
  return caseMessage({
    title: permanent ? t('case_title_blocked_permanent', lang) : t('case_title_blocked', lang),
    tone: permanent ? 'fail' : 'warn',
    user: { name: message?.author?.username || userId, id: userId },
    avatarUrl: typeof message?.author?.displayAvatarURL === 'function'
      ? message.author.displayAvatarURL({ extension: 'png', size: 128 })
      : null,
    caseId: caseId({ userId, reason: state?.reason || '', at: 0, strike, action: permanent ? 'permanent' : 'blocked' }),
    reason: { title: t('case_reason', lang), body: guardReasonText(state?.reason, lang) },
    note: {
      title: t('case_note', lang),
      body: `${t('case_strike_line', lang, { strike })}\n${body}${permanent ? '' : `\n${t('case_lift_line', lang)}`}`,
    },
    id: userId,
    footer: message?.client?.user?.username || null,
  });
}

/** Staff channel: the configured alert channel, else the unique staff-log. */
async function guardAlertChannel(message) {
  const wanted = config.adminAlertChannelId;
  const client = message?.client;
  if (wanted && client?.channels?.fetch) {
    try { const channel = await client.channels.fetch(wanted); if (channel?.send) return channel; }
    catch { /* fall back to the channel name below */ }
  }
  const channels = [...(message?.guild?.channels?.cache?.values?.() || [])]
    .filter(channel => channel?.name === 'staff-log' && typeof channel.send === 'function' && channel.isTextBased?.());
  return channels.length === 1 ? channels[0] : null;
}

/**
 * Record one kind of abuse for this account and answer it.
 *
 * Returns true when a violation was recorded, so the caller stops the request:
 * the warning or block notice is the reply, and running the command on top of it
 * would reward the behaviour with an answer.
 */
async function recordAbuse(message, kind, lang) {
  const userId = message?.author?.id;
  if (!userId || userId === config.ownerId) return false;
  let reason;
  try { reason = abuseDetector.observe(userId, kind); }
  catch { return false; }
  if (!reason) return false;
  let outcome;
  // A hostile upload is an attack, not a mistake: the default is a permanent block
  // of this bot's command surface (never a Discord ban), liftable with `.guard reset`.
  const blockPermanent = String(process.env.HOSTILE_BLOCK || 'permanent').toLowerCase() === 'permanent' && reason === 'hostile-upload';
  try { outcome = abuseGuard.record(userId, { reason, permanent: blockPermanent }); }
  catch (error) {
    console.warn(`Abuse guard storage failure: ${/^[A-Za-z0-9_]{1,40}$/.test(String(error?.code || '')) ? error.code : 'unknown'}`);
    return false;
  }
  // The account gets the same card staff see, minus the moderator row: the
  // reason, what it means for them and the reference to quote back.
  const at = Date.now();
  const permanent = outcome.action === 'permanent';
  const reference = caseId({ userId, reason, at, strike: outcome.strike, action: outcome.action });
  const actionText = permanent
    ? t('guard_staff_permanent', lang)
    : t('guard_staff_temporary', lang, { duration: formatDuration(outcome.remainingMs) });
  const avatarUrl = typeof message?.author?.displayAvatarURL === 'function'
    ? message.author.displayAvatarURL({ extension: 'png', size: 128 })
    : null;
  const notice = caseMessage({
    title: permanent ? t('case_title_blocked_permanent', lang) : t('case_title_blocked', lang),
    tone: permanent ? 'fail' : 'warn',
    user: { name: message?.author?.username || userId, id: userId },
    avatarUrl,
    caseId: reference,
    date: at,
    reason: { title: t('case_reason', lang), body: guardReasonText(reason, lang) },
    note: {
      title: t('case_note', lang),
      body: `${t('case_strike_line', lang, { strike: outcome.strike })}\n${actionText}${permanent ? '' : `\n${t('case_lift_line', lang)}`}`,
    },
    id: userId,
    footer: message?.client?.user?.username || null,
  });
  await safeReply(message, notice).catch(() => {});
  // Staff see the account and what it did; the user id is never a live mention.
  try {
    const channel = await guardAlertChannel(message);
    if (channel) {
      await channel.send(caseMessage({
        title: permanent ? t('case_title_banned', lang) : t('case_title_warned', lang),
        tone: permanent ? 'fail' : 'warn',
        user: { name: message?.author?.username || 'unknown', id: userId },
        avatarUrl,
        caseId: reference,
        moderator: message?.client?.user?.username || t('case_moderator_bot', lang),
        date: at,
        reason: { title: t('case_reason', lang), body: guardReasonText(reason, lang) },
        note: {
          title: t('case_note', lang),
          body: `${t('case_strike_line', lang, { strike: outcome.strike })}\n${actionText}`,
        },
        id: userId,
        footer: message?.client?.user?.username || null,
      }));
    }
  } catch { /* an alert that cannot be delivered must not break the request */ }
  return true;
}

// Which failure codes count as trying to make the bot misbehave, rather than a
// request that simply could not be served.
const ABUSE_ERROR_KINDS = Object.freeze({
  GET_UNSAFE_URL: 'unsafe-input',
  GET_TOO_LARGE: 'oversized',
  HOSTILE_INPUT: 'hostile-upload',
});

async function recordFailureAbuse(message, error, lang) {
  const code = String(error?.code || '');
  const kind = ABUSE_ERROR_KINDS[code]
    || (/exceeds the size limit/i.test(String(error?.message || '')) ? 'oversized' : null);
  if (!kind) return false;
  return recordAbuse(message, kind, lang);
}

function remainingCooldown(message) {
  if (message.author.id === config.ownerId || accessStore.status(message.author.id).premiumUntil) return 0;
  const last = lastStarted.get(message.author.id);
  if (last === undefined || message[SELECTION_INPUT]?.detectionStartedAt === last) return 0;
  return Math.max(0, currentCooldownMs() - (Date.now() - last));
}

function safeOutputName(inputName, outputExtension, suffix = '.deobfuscated') {
  const base = path.basename(inputName, path.extname(inputName))
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .slice(0, 70) || 'script';
  return `${base}${suffix}${outputExtension}`;
}

function outputExtensionFor(tool, inputName) {
  if (tool?.key === 'namelogger') return '.json';
  if (tool?.key === 'goofyenv') return '.luau';
  if (tool?.key === 'eat') return '.lua';
  if (tool?.key === 'luau-bytecode' || tool?.key === 'mnv') return '.luau';
  // 2.x is delivered as Lua source when the lift holds, so it is not a `.luau`.
  if (tool?.key === 'mnv2') return '.lua';
  if (tool?.key === 'luac' || tool?.key === 'psu' || tool?.key === 'ironbrew2' || tool?.key === 'hercules' || tool?.key === 'exfuscator') return '.lua';
  return path.extname(String(inputName || '')).toLowerCase() === '.luau' ? '.luau' : tool.outputExtension;
}

/**
 * Localized user-facing error. Never exposes stack traces or secrets.
 * All keys live in src/i18n.js.
 */
// Generic failures get a short correlation ref instead of a dead end. Only the
// error code and the ref are logged: never the message, never user content.
function internalFailureNotice(error, lang, stage = 'processing') {
  const ref = require('crypto').randomBytes(3).toString('hex');
  const raw = String(error?.code || error?.name || 'unknown');
  // Only a bounded machine token is echoed: never the message, never content.
  const code = /^[A-Za-z0-9_.-]{1,40}$/.test(raw) ? raw : 'unknown';
  const safeStage = /^[a-z]{1,20}$/.test(String(stage)) ? stage : 'processing';
  console.warn(`Unclassified handler failure: code=${code} stage=${safeStage} ref=${ref}`);
  const detail = code === 'unknown' ? '' : ` \u00b7 code: ${code}`;
  return `${t('err_internal_error', lang)}\n\nRef: ${ref}${detail}`;
}

function userError(error, lang) {
  const resolvedLang = DEFAULT_LANGUAGE;
  const code = error.code;

  // CLYDE_FAILED: distinguish unrecognized input from a failed lift,
  // surfacing the engine's real detail when available (no secrets).
  if (code === 'CLYDE_FAILED') {
    const detail = String(error.message || '').trim();
    if (/did not recognize this input|does not look like Clyde output/i.test(detail)) {
      return t('err_clayde_unrecognized', resolvedLang);
    }
    // The engine's stage/reason must survive to the user, but the sentence
    // around it has to be localized: the prefix used to be hardcoded Arabic
    // even for en/rs users.
    if (detail) return t('err_clayde_detail', resolvedLang, { detail });
    return t('err_clayde_failed', resolvedLang);
  }

  // NO_OUTPUT: the engine exited cleanly but wrote nothing. This is a real,
  // explainable outcome (unsupported variant), not an internal fault.
  if (code === 'DECOMPLIER_PSU_ISOLATION') return t('err_decomplier_psu_isolation', resolvedLang);
  if (['DECOMPLIER_UNKNOWN', 'DECOMPLIER_AMBIGUOUS', 'DECOMPLIER_MISSING', 'DECOMPLIER_FAILED', 'DECOMPLIER_INVALID_OUTPUT', 'DECOMPLIER_CONFIG'].includes(code)) return t(`err_${code.toLowerCase()}`, resolvedLang, { family: /^[A-Za-z0-9_-]{1,48}$/.test(error.family || '') ? error.family : 'unknown' });
  if (code === 'LUAU_BYTECODE_FAILED') return 'Could not decompile this Luau bytecode. The version or format may be unsupported, malformed, or exceed the processing limits. No bytecode was executed.';
  if (code === 'LUAC_FAILED') return 'Could not decompile this file. Provide compatible Lua bytecode; Luau bytecode is not supported. The file may be malformed or the decompiler unavailable.';
  if (code === 'NO_OUTPUT') return t('err_no_output', resolvedLang);
  if (code === 'SELECTION_DELIVERY_FAILED') {
    return t(error.reason === 'payload' ? 'selection_too_large' : 'selection_delivery_failed', resolvedLang);
  }

  if (['PSU_STAGE_ENGINE','PSU_STAGE_RAW_OUTPUT','PSU_PARSE_FAILED','PSU_UNSUPPORTED_SYNTAX','PSU_STAGE_WRAPPER','PSU_STAGE_PAYLOAD','PSU_STAGE_CHUNK','PSU_STAGE_INSTRUCTIONS','PSU_STAGE_LIFT','PSU_UNLUAC_FAILED','PSU_SOURCE_FAILED'].includes(code)) return t('err_psu_stage', resolvedLang, {stage:code});
  if (['PSU_RAW_MISSING','PSU_RAW_EMPTY','PSU_RAW_BINARY','PSU_RAW_ENCODING','PSU_RAW_SYNTAX','PSU_RAW_GOTO_SCOPE'].includes(code)) return t(`err_${code.toLowerCase()}`, resolvedLang);
  if (['PSU_LOGGER_UNAVAILABLE','PSU_LOGGER_FAILED','PSU_LOGGER_SYNTAX'].includes(code)) return t(`err_${code.toLowerCase()}`, resolvedLang);
  if (code === 'PSU_UNAVAILABLE' || code === 'PSU_FAILED') return t(code === 'PSU_UNAVAILABLE' ? 'err_psu_unavailable' : 'err_psu_failed', resolvedLang);
  if (code === 'GOOFY_UNAVAILABLE' || code === 'GOOFY_FAILED' || code === 'GOOFY_UNSUPPORTED_PROFILE') return t(code === 'GOOFY_UNAVAILABLE' ? 'err_goofy_unavailable' : code === 'GOOFY_UNSUPPORTED_PROFILE' ? 'err_goofy_unsupported_profile' : 'err_goofy_failed', resolvedLang);
  if (code === 'AZT_UNAVAILABLE') return t('err_azt_unavailable', resolvedLang);
  if (code === 'AZT_UNSUPPORTED') return t('err_azt_unsupported', resolvedLang);
  if (code === 'AZT_FAILED') return t('err_azt_failed', resolvedLang);
  if (code === 'POLSEC_UNAVAILABLE') return t('err_flc_unavailable', resolvedLang);
  if (code === 'POLSEC_UNSUPPORTED') return t('err_flc_unsupported', resolvedLang);
  if (code === 'POLSEC_FAILED' || code === 'POLSEC_RUN_FAILED') return t('err_flc_failed', resolvedLang);
  if (code === 'PHS1XO_UNAVAILABLE') return t('err_phs_unavailable', resolvedLang);
  if (code === 'PHS1XO_UNSUPPORTED') return t('err_phs_unsupported', resolvedLang);
  if (code === 'PHS1XO_FAILED') return t('err_phs_failed', resolvedLang);
  if (code === 'VMP_UNAVAILABLE' || code === 'VMP_FAILED') return t(code === 'VMP_UNAVAILABLE' ? 'err_vmp_unavailable' : 'err_vmp_failed', resolvedLang);
  if (['EAT_UNAVAILABLE', 'EAT_FAILED', 'EAT_OPTIONS'].includes(code)) return t(`err_${code.toLowerCase()}`, resolvedLang);
  if (code === 'XHIDER_FAILED') return t('err_xhider_failed', resolvedLang);
  if (code === 'EXF_UNSUPPORTED') return t('err_exf_unsupported', resolvedLang);
  if (code === 'EXF_RECONSTRUCTION_UNAVAILABLE') {
    return t('err_exf_reconstruction_unavailable', resolvedLang, {reason:'reconstruction did not produce a supported result'});
  }
  if (code === 'EXF_UNAVAILABLE' || code === 'EXF_FAILED') return t(code === 'EXF_UNAVAILABLE' ? 'err_exf_unavailable' : 'err_exf_failed', resolvedLang);
  if (code === 'DUMPER_OPTION_UNSUPPORTED') return t('err_dump_options', resolvedLang);
  if (code === 'EXF_ENV_UNAVAILABLE') return t('err_exfenv_unavailable', resolvedLang);
  if (code === 'DUMPER_SANDBOX_UNAVAILABLE') return 'Arena Env could not start the required OS sandbox. No unsandboxed retry was attempted; check bubblewrap and host namespace support. The legacy backend is disabled in this mode.';
  if (code === 'DUMPER_UNAVAILABLE') return t('err_dumper_unavailable', resolvedLang);
  if (code === 'DUMPER_EMPTY') return t('err_dumper_empty', resolvedLang);
  if (code === 'DUMPER_SENSITIVE_OUTPUT') return 'Output withheld by the configured-secret safety check. No file was attached.';
  if (code === 'SNV_CLEAN_FAILED') return t('err_snv_clean_failed', resolvedLang);
  if (code === 'ETIMEDOUT') return t('err_timeout', resolvedLang);
  if (code === 'NOT_25MS') return 'The Prometheus25 adapter requires the 25ms discord.gg/25ms banner. No output file was created.';
  if (code === 'ENGINE_EMPTY') return 'The Prometheus25 engine returned no raw output. No file was attached.';
  // The input could not be fetched. These used to fall through to the generic
  // "internal error … Ref: … code: ENOTFOUND", which reported the bot's own
  // network as a bug in the deobfuscator. A name that will not resolve and a
  // connection that was refused are outcomes, and they clear on their own.
  const transportCodes = {
    GET_DNS: 'err_input_unreachable', GET_NETWORK: 'err_input_unreachable',
    GET_FAILED: 'err_input_unreachable', GET_TIMEOUT: 'err_input_download_timeout',
    ENOTFOUND: 'err_input_unreachable', EAI_AGAIN: 'err_input_unreachable',
    ECONNREFUSED: 'err_input_unreachable', ECONNRESET: 'err_input_unreachable',
    EPIPE: 'err_input_unreachable', EHOSTUNREACH: 'err_input_unreachable', ENETUNREACH: 'err_input_unreachable',
    GET_EMPTY: 'err_input_empty', GET_NOT_TEXT: 'err_input_not_text',
  };
  if (Object.hasOwn(transportCodes, code)) {
    return t(transportCodes[code], resolvedLang, { code: String(code).toLowerCase() });
  }
  if (code === 'OUTPUT_LIMIT') return t('err_file_too_large', resolvedLang, { max: config.maxOutputBytes });
  if (code === 'SYNTAX_INVALID') return String(error.message || t('err_deobfuscation_failed', resolvedLang)).slice(0, 600);
  if (code === 'OUTPUT_SYNTAX_INVALID') return t('err_output_syntax_invalid', resolvedLang);
  if (code === 'INPUT_LIMIT' || code === 'DUMPER_INPUT_LIMIT') return t('err_file_too_large', resolvedLang, { max: config.maxInputBytes });
  if (code === 'FORMAT_FAILED') return t('err_deobfuscation_failed', resolvedLang);
  if (code === 'MOONSEC_LIFT_FAILED') return t('err_moonsec_lift_failed', resolvedLang);
  if (code === 'MOONSEC_DECOMPILE_FAILED') return t('err_moonsec_decompile_failed', resolvedLang);
  if (code === 'MOONSEC_QUALITY_REJECTED') return t('err_unsupported_format', resolvedLang);
  if (code === 'MOONSEC_V2_FAILED') return t('err_moonsec_v2_failed', resolvedLang);
  if (code === 'IRONVEIL_FAILED') return t('err_ironveil_failed', resolvedLang);
  if (code === 'IRONVEIL_UNAVAILABLE') return t('err_ironveil_unavailable', resolvedLang);
  if (code === 'IRONBREW2_UNSUPPORTED' && error?.reasonKey === 'captured_scope') return t('err_ironbrew2_captured_scope', resolvedLang);
  if (['IRONBREW2_UNSUPPORTED', 'IRONBREW2_UNAVAILABLE', 'IRONBREW2_FAILED'].includes(code)) return t(`err_${code.toLowerCase()}`, resolvedLang);
  if (code === 'LUAST_FAILED') return t('err_luast_failed', resolvedLang);
  if (code === 'LUAST_PARTIAL') {
    const reasons = {
      LEVEL2: 'err_luast_reason_level2', KEY_SCHEDULE: 'err_luast_reason_key_schedule',
      AMBIGUOUS_STRINGS: 'err_luast_reason_ambiguous_strings', CONTROL_FLOW: 'err_luast_reason_control_flow',
      UNSUPPORTED_VARIANT: 'err_luast_reason_unsupported_variant',
    };
    return [t('err_luast_partial', resolvedLang), Object.hasOwn(reasons, error.reason) ? t(reasons[error.reason], resolvedLang) : null].filter(Boolean).join('\n');
  }
  if (code === 'LUAST_UNAVAILABLE') return t('err_luast_unavailable', resolvedLang);
  if (code === 'LUAST_INVALID_OUTPUT') return t('err_luast_invalid_output', resolvedLang);
  const herculesErrors = {
    HERCULES_ANALYSIS_REPORT: 'err_hercules_analysis_report',
    HERCULES_UNSUPPORTED_FORMAT: 'err_hercules_unsupported_format',
    HERCULES_NO_PAYLOAD: 'err_hercules_no_payload',
    HERCULES_MALFORMED_VM: 'err_hercules_malformed_vm',
    HERCULES_MALFORMED_BYTECODE: 'err_hercules_malformed_bytecode',
    HERCULES_TRUNCATED_PAYLOAD: 'err_hercules_truncated',
    HERCULES_INTERNAL_ERROR: 'err_hercules_internal',
    HERCULES_INCOMPLETE: 'err_hercules_incomplete',
  };
  if (Object.hasOwn(herculesErrors, code)) return t(herculesErrors[code], resolvedLang);
  if (code === 'HERCULES_FAILED') return t('err_hercules_failed', resolvedLang);
  if (code === 'HERCULES_UNAVAILABLE') return t('err_hercules_unavailable', resolvedLang);
  if (code === 'HERCULES_INVALID_OUTPUT') return t('err_hercules_invalid_output', resolvedLang);
  if (code === 'HERCULES_LUAU_SYNTAX') return t('err_hercules_luau_syntax', resolvedLang);
  if (code === 'F77_FAILED') {
    // Only fixed internal reason codes are exposed, never raw engine output.
    const reasons = new Map([
      ['engine-unavailable', 'err_77_engine_unavailable'],
      ['engine-permission', 'err_77_engine_permission'],
      ['unliftable', 'err_77_unliftable'],
      ['blob-unparsed', 'err_77_blob_unparsed'],
    ]);
    if (error.stage === 'lift' && reasons.has(error.failure)) return t(reasons.get(error.failure), resolvedLang);
    if (error.stage === 'source' && error.failure === 'label-scope'
      && Number.isSafeInteger(error.line) && error.line > 0 && error.line <= 1_000_000
      && Number.isSafeInteger(error.column) && error.column >= 0 && error.column <= 1_000_000) {
      return t('err_77_label_scope', resolvedLang, { line: error.line, column: error.column + 1 });
    }
    const stages = new Set(['lift', 'bytecode', 'decompile', 'upvalues', 'source']);
    return t(stages.has(error.stage) ? `err_77_${error.stage}` : 'err_77_failed', resolvedLang);
  }
  if (code === 'LUAOBF_FAILED' || code === 'LUAOBF_QUALITY_REJECTED') return t('err_luaobfuscator_failed', resolvedLang);
  // The decoder file is missing from the running image: that is a deployment
  // fault the operator must fix, and saying so beats "internal error".
  // The handshake got an answer and the host named its reason, so the reason is
  // what the user needs: a fixed code from the host, never its message text.
  const refusal = /^OBSCURA_ERR_([A-Z0-9_]{1,24})$/.exec(String(code || ''));
  if (refusal) return t('err_get_host_refused', resolvedLang, { code: refusal[1].toLowerCase() });
  // The engine binary/interpreter is missing or not executable on this host.
  if (code === 'ENOENT' || code === 'EACCES') return t('err_engine_unavailable', resolvedLang);
  if (code === 'ENGINE_EXIT') return t('err_engine_exit', resolvedLang);
  if (code === 'INVALID_UTF8') return t('err_invalid_utf8', resolvedLang);
  if (code === 'INVALID_SOURCE') return t('err_unsupported_format', resolvedLang);
  if (code === 'SELECTION_BUSY') return t('detect_select_busy', resolvedLang);
  // The job is stopped, not degraded: say so, and say why, without repeating the
  // file's own content.
  if (code === 'HOSTILE_INPUT') return t('err_hostile_input', resolvedLang);
  if (code === 'SANDBOX_REFUSED') return 'The engine\'s run reached outside its sandbox, so its output was refused rather than returned. Nothing was delivered. The attempt is recorded.';
  if (code === 'SAFE_MODE') return 'Safe mode is on: this command executes the submitted file, so it is disabled for now. Static commands still work — `.detect`, `.hook`, `.deobf`, `.format`. An operator can turn it off with SAFE_MODE=0.';
  // `.obs` only speaks for the two Obscura shapes it can actually read. Saying
  // which ones, and pointing at the engines that may know the input, is the
  // answer; an "internal error" hid that behind a fault that never happened.
  if (code === 'MNV_V1_WRONG_FAMILY') return t('err_mnv_wrong_family', resolvedLang, { right: '.mnv2' });
  if (code === 'MNV_V2_NOT_LIFTED') {
    // Three different stops, three different sentences: an opcode with no rule,
    // a lift that ran and was refused, and a lift whose candidate did not behave
    // like the upload. Saying "an unmapped opcode" for all three named nothing.
    const read = error?.read;
    // Both halves when the naming table was read: without `named` the sentence
    // still has to read, and must not claim a measurement it does not have.
    const counted = read && read.opcodes
      ? Number.isInteger(read.named)
        ? ` — this build uses ${read.opcodes} opcodes in ${read.held} instructions across ${read.tables} table(s): ${read.named} of them are named by measurement, ${read.unnamed} have no rule yet`
        : ` — this build uses ${read.opcodes} opcodes in ${read.held} instructions across ${read.tables} table(s), and ${read.unnamed} of them have no rule`
      : '';
    const why = Number.isInteger(error?.opcode)
      ? `opcode ${error.opcode} has no rule yet${counted}`
      : error?.pass
        ? `the lift stopped at ${error.reason || 'LIFT_FAILED'}: ${String(error.pass).replace(/[{}]/g, '').slice(0, 160)}`
        : `the lift refused (${error?.reason || 'no reason was given'})`;
    return t('err_mnv_v2_not_lifted', resolvedLang, { version: error?.detail || '2.x', why });
  }
  // A decoy is not a reader gap: the chunk runs and prints the obfuscator's own
  // watermark, so the reply quotes that line instead of promising an update.
  if (code === 'MNV_DECOY_OUTPUT') {
    const banner = typeof error?.banner === 'string' && error.banner.trim()
      ? error.banner.trim().slice(0, 160)
      : 'a decoy banner';
    return t('err_mnv_decoy_output', resolvedLang, { version: error?.detail || '2.x', banner });
  }
  if (code === 'MNV_RUNTIME_DISABLED') return t('err_mnv_runtime_disabled', resolvedLang);
  if (code === 'MNV_INPUT_NO_CODE') return t('err_mnv_input_no_code', resolvedLang);
  if (code === 'MNV_V2_NOT_READ') {
    const why = error?.pass
      ? `${error.pass}${error.reason && error.reason !== error.pass ? ` (${error.reason})` : ''}`
      : 'no reason was reported';
    return t('err_mnv_v2_not_read', resolvedLang, { version: error?.detail || '2.x', why: String(why).replace(/[{}]/g, '').slice(0, 200) });
  }
  if (code === 'MNV_V2_UNSUPPORTED') {
    const version = typeof error?.detail === 'string' && error.detail.trim() ? error.detail.trim() : '2.x';
    return t('err_mnv_v2_unsupported', resolvedLang, { version });
  }
  if (code === 'MNV_RUNTIME_FAILED') {
    const raw = typeof error?.detail === 'string' ? error.detail.trim() : '';
    // Turn the CLI's own words into the next action instead of leaving the
    // reader with a stack-trace-shaped sentence. The order matters: a run that
    // was killed can also mention CoreCLR, and a crash line usually contains
    // both "Exception:" and the extraction failure it came from.
    const hint = !raw ? t('err_mnv_runtime_failed_silent', resolvedLang)
      : /no entry/i.test(raw) ? t('err_mnv_runtime_failed_no_entry', resolvedLang)
      : /no output file/i.test(raw) ? t('err_mnv_runtime_failed_empty', resolvedLang)
      : /no chunk|bad chunk/i.test(raw) ? t('err_mnv_runtime_failed_no_chunk', resolvedLang)
      : /TIMEOUT/.test(raw) ? t('err_mnv_runtime_failed_timeout', resolvedLang)
      : /signal\s+(?:SIGXFSZ|SIGKILL|SIGSEGV|SIGABRT)/i.test(raw) ? t('err_mnv_runtime_failed_resource', resolvedLang)
      : /VM program extraction failed[^]*?(?:attempt to|not a valid member)/i.test(raw)
        ? t('err_mnv_runtime_failed_no_env', resolvedLang)
      : /VM program extraction failed/i.test(raw) ? t('err_mnv_runtime_failed_no_dump', resolvedLang)
      : /VMSpecError|opcode handler|Decompiler/i.test(raw) ? t('err_mnv_runtime_failed_variant', resolvedLang)
      : /CoreCLR|0x8007|Failed to create|Unhandled exception/i.test(raw) ? t('err_mnv_runtime_failed_runtime', resolvedLang)
      : /Exception:/.test(raw) ? t('err_mnv_runtime_failed_crash', resolvedLang)
      : t('err_mnv_runtime_failed_silent', resolvedLang);
    return t('err_mnv_runtime_failed', resolvedLang, { said: raw || 'the CLI exited without a message', hint });
  }
  if (code === 'MNV_RUNTIME_UNAVAILABLE') return t('err_mnv_runtime_unavailable', resolvedLang);
  if (code === 'OBSCURA_NOT_DETECTED') return t('err_obscura_not_detected', resolvedLang);
  if (code === 'OBSCURA_INPUT') return t('err_obscura_input', resolvedLang, { max: config.maxInputBytes });

  // Delivery problems are named as delivery problems.
  if (code === 'ATTACHMENT_UPLOAD_FAILED') {
    return t('err_delivery_failed', resolvedLang);
  }
  // A tool-specific failure code means an engine gave up on this input, not
  // that the bot broke. These used to fall through to the generic "internal
  // error", which hid the real outcome from the user.
  if (typeof code === 'string' && /^[A-Za-z0-9]{2,30}(?:_[A-Za-z0-9]{2,30})*$/.test(code)
    && /_(?:FAILED|ERROR|INVALID|REJECTED|UNSUPPORTED|UNAVAILABLE|PARTIAL|LIMIT)$/.test(code)) {
    return t('err_engine_could_not_process', resolvedLang, { code });
  }
  // Surface only safe, pre-approved messages; everything else is generic.
  const message = String(error.message || '').trim();
  const safePrefixes = ['Attach ', 'The replied-to message', 'Only HTTPS', 'Only the standard HTTPS', 'URLs with credentials', 'Private or local', 'Local or internal', 'The URL ', 'Invalid URL.', 'Failed to download URL', 'The file exceeds', 'The download timed out.', 'Supported extensions:', 'The downloaded file'];
  const isSafe = safePrefixes.some((p) => message.startsWith(p));
  if (isSafe) return message;

  return t('err_internal_error', resolvedLang);
}

// Engine messages and filenames can contain submitted source or secrets. Log
// only bounded, fixed diagnostic codes so production failures are observable
// without copying user content to the host logs.
function f77FailureLog(error) {
  if (error?.code !== 'F77_FAILED') return null;
  const stages = new Set(['lift', 'bytecode', 'decompile', 'upvalues', 'source']);
  const reasons = new Set(['engine-unavailable', 'engine-permission', 'unliftable', 'blob-unparsed', 'label-scope']);
  const causes = new Set(['ENGINE_EXIT', 'ENOENT', 'EACCES', 'SYNTAX_INVALID', 'FORMAT_FAILED', 'INVALID_SOURCE']);
  const stage = stages.has(error.stage) ? error.stage : 'unknown';
  const reason = reasons.has(error.failure) ? error.failure : 'unknown';
  const cause = causes.has(error.cause?.code) ? error.cause.code : 'unknown';
  const exit = Number.isInteger(error.cause?.exitCode) && error.cause.exitCode >= 0 && error.cause.exitCode <= 255
    ? String(error.cause.exitCode) : 'unknown';
  const location = stage === 'source' && reason === 'label-scope'
    && Number.isSafeInteger(error.line) && error.line > 0 && error.line <= 1_000_000
    && Number.isSafeInteger(error.column) && error.column >= 0 && error.column <= 1_000_000
    ? ` line=${error.line} column=${error.column + 1}` : '';
  return `[77Fuscator] stage=${stage} reason=${reason} cause=${cause} exit=${exit}${location}`;
}

// Only fixed, allowlisted diagnostic labels are copied to logs. Exception
// messages may embed submitted source, even after a tool-generated prefix.
function exfuscatorFailureLog(error, elapsedMs, inputSize) {
  if (error?.code !== 'EXF_FAILED') return null;
  const cause = error.cause || {};
  const causes = new Set(['ENGINE_EXIT', ...Object.keys(os.constants.errno)]);
  const signals = new Set(Object.keys(os.constants.signals));
  const reasons = new Set([
    'source limit', 'AST node limit', 'no unique supported transport candidate',
    'invalid or unsupported transport', 'output size limit', 'generated Lua syntax invalid',
    'invalid input or output', 'only .lua output is supported',
  ]);
  const lines = [];
  for (const line of String(cause.stderr || '').split(/\r?\n/)) {
    if (line === 'EXF_INPUT=vm' || line === 'EXF_INPUT=partial') {
      lines.push(line);
    } else if (/^CLEANUP_STATUS=(?:applied|failed)(?:;.*)?$/.test(line)) {
      lines.push(line.startsWith('CLEANUP_STATUS=applied') ? 'CLEANUP_STATUS=applied' : 'CLEANUP_STATUS=failed');
    } else if (line.startsWith('Analysis failed:')) {
      let reason = line.slice('Analysis failed:'.length).trim();
      if (reason === 'only .lua output is supported; Luau does not support goto') reason = 'only .lua output is supported';
      lines.push('Analysis failed: ' + (reasons.has(reason) ? reason : 'other'));
    }
  }
  // Keep only whole trailing safe lines, with a maximum of 200 characters.
  let stderrTail = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines[i] + (stderrTail ? '\n' + stderrTail : '');
    if (candidate.length > 200) break;
    stderrTail = candidate;
  }
  const info = {
    code: 'EXF_FAILED',
    causeCode: cause.code == null ? null : causes.has(cause.code) ? cause.code : 'other',
    exitCode: Number.isInteger(cause.exitCode) && cause.exitCode >= 0 && cause.exitCode <= 255 ? cause.exitCode : null,
    signal: signals.has(cause.signal) ? cause.signal : cause.signal == null ? null : 'other',
    elapsedMs: Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 ? elapsedMs : null,
    inputSize: Number.isSafeInteger(inputSize) && inputSize >= 0 ? inputSize : null,
    stderrTail,
  };
  return '[ExFuscator] ' + JSON.stringify(info);
}

function ironveilFailureLog(error) {
  if (!['IRONVEIL_FAILED', 'IRONVEIL_UNAVAILABLE'].includes(error?.code)) return null;
  const cause = ['ENGINE_EXIT', 'ENOENT', 'EACCES', 'ETIMEDOUT'].includes(error.cause?.code)
    ? error.cause.code : 'unknown';
  const stage = error.code === 'IRONVEIL_FAILED' ? 'decode' : 'startup';
  return `[IronVeil] stage=${stage} cause=${cause}`;
}

function herculesFailureLog(error) {
  if (!['HERCULES_FAILED', 'HERCULES_UNAVAILABLE', 'HERCULES_INVALID_OUTPUT'].includes(error?.code)) return null;
  const cause = ['ENGINE_EXIT', 'ENOENT', 'EACCES', 'ETIMEDOUT'].includes(error.cause?.code)
    ? error.cause.code : 'unknown';
  const stage = error.code === 'HERCULES_INVALID_OUTPUT' ? 'validation'
    : error.code === 'HERCULES_FAILED' ? 'decode' : 'startup';
  return `[Hercules] stage=${stage} cause=${cause}`;
}

function clydeReviewNote(codes, lang) {
  if (!Array.isArray(codes)) codes = ['unavailable'];
  const allowed = new Set(['stack', 'undefined', 'uninitialized', 'field', 'stalled', 'unavailable', 'native', 'vmretained', 'callmeta']);
  const normalized = [...new Set(codes.map(code => allowed.has(code) ? code : 'unavailable'))];
  if (!normalized.length) return t('status_clyde_no_findings', lang);
  return [t('status_clyde_review', lang), ...normalized.map(code => `• ${t('status_clyde_' + code, lang)}`),
    t('status_clyde_review_limit', lang)].join('\n');
}

// Engine review codes are whitelisted; warning text may contain user-controlled
// source and must never be sent directly to Discord.
function engineReviewNote(engine, codes, lang) {
  const allowed = engine === 'wearedevs' ? new Set(['step-failed', 'warning', 'unavailable'])
    : engine === 'rbxlol' ? new Set(['warning', 'unavailable']) : new Set();
  const normalized = Array.isArray(codes) ? [...new Set(codes.map(code => allowed.has(code) ? code : 'unavailable'))] : ['unavailable'];
  if (!normalized.length) return t('status_engine_review_clean', lang);
  return [t('status_engine_review', lang), ...normalized.map(code => `• ${t('status_engine_' + code.replace('-', '_'), lang)}`),
    t('status_engine_review_limit', lang)].join('\n');
}

function detectEngine(buffer) {
  try {
    const source = buffer.toString('utf8');
    if (DEOBF_DETECTION[0][1].test(source)) return 'hercules';
    try {
      const detectorPath = path.join(paths().weAreDevsDir, 'src', 'index.js');
      const { identify, parse } = require(detectorPath);
      const chunk = parse(source, { name: 'input.lua' });
      if (identify(source, chunk).prometheus) return 'wearedevs';
    } catch {
      // Optional WeAreDevs files must not prevent other engines from starting.
    }
    // LuaObfuscator often contains loadstring(), which is also a Clyde signal.
    // Use the upstream structural detector first, but only for plausible inputs.
    const luaObfuscatorCandidate = /LuaObfuscator\.com|Much Love,\s*Ferib|LOL!/i.test(source)
      || (source.includes('math.ldexp') && source.includes('bit32'))
      || (source.includes('string.char') && source.includes('bit32') && source.includes('bxor'));
    if (luaObfuscatorCandidate) {
      try {
        const detectorPath = path.join(paths().luaObfuscatorDir, 'Utils', 'io.js');
        const { det } = require(detectorPath);
        if (det(source).matched) return 'luaobfuscator';
      } catch {
        // Optional engine files must not prevent the bot from starting or
        // break detection of the other bundled engines.
      }
    }
    for (const [toolKey, pattern] of DEOBF_DETECTION) {
      if (pattern.test(source)) return toolKey;
    }
  } catch {
    // Not readable as UTF-8; fall through to default below.
  }
  // Default to Clyde as the most general stack-VM deobfuscator.
  return 'clyde';
}

function nonEmptyContent(value, fallback = 'Could not process the request.') {
  const text = String(value ?? '').trim();
  return text || fallback;
}


function discordErrorCode(error, fallback = 'ATTACHMENT_UPLOAD_FAILED') {
  const code = String(error?.code || '');
  return /^[A-Z0-9_]{1,50}$/i.test(code) ? code : fallback;
}

async function requireReportedAttachments(message, expectedNames) {
  // Discord's message attachments array excludes files displayed by V2 File
  // components. Inspect the returned components, not our outgoing payload:
  // an unresolved attachment:// reference by itself is not upload evidence.
  const attachments = message?.attachments;
  const components = message?.components;
  if (attachments === undefined && components === undefined) return message;
  const found = new Set();
  const items = Array.isArray(attachments) ? attachments
    : typeof attachments?.values === 'function' ? [...attachments.values()] : [];
  for (const item of items) {
    const name = item?.name ?? item?.filename;
    if (typeof name === 'string') found.add(name);
  }
  function visit(component) {
    const data = typeof component?.toJSON === 'function' ? component.toJSON() : component;
    if (!data || typeof data !== 'object') return;
    if (data.type === 13 && typeof data.name === 'string' && data.file) {
      const media = data.file;
      const resolvedId = typeof media.attachment_id === 'string' && /^\d+$/.test(media.attachment_id);
      const resolvedUrl = typeof media.url === 'string' && /^https:\/\//i.test(media.url)
        && Number.isSafeInteger(data.size) && data.size >= 0;
      if (resolvedId || resolvedUrl) found.add(data.name);
    }
    if (Array.isArray(data.components)) data.components.forEach(visit);
  }
  if (Array.isArray(components)) components.forEach(visit);
  // Some callers supply a count-only attachment collection (e.g. a mock).
  // Real discord.js collections are enumerable and are checked by name.
  const countOnly = attachments && !Array.isArray(attachments) && typeof attachments.values !== 'function'
    && components === undefined && Number.isInteger(attachments.size) && attachments.size >= expectedNames.length;
  if (!countOnly && !expectedNames.every(name => found.has(name))) {
    if (typeof message?.delete === 'function') await message.delete().catch(() => {});
    throw Object.assign(new Error('attachment missing'), { code: 'ATTACHMENT_UPLOAD_FAILED' });
  }
  return message;
}

// Every Components V2 message is measured before it is sent.
//
// Discord counts nested components against a hard cap of 40 per message (and
// every text display against 4000 characters) and answers a payload over either
// with a bare "Invalid Form Body" 400: no field, no reason. That is what turned
// an oversized engine picker into "could not display engine selection
// buttons". Measuring here means an oversized card loses a decorative label
// instead of failing, and a payload that cannot shrink fails with a code that
// names the cause instead of a generic send error.
function withComponentsV2Flag(payload) {
  if (!Array.isArray(payload?.components) || !payload.components.length ||
      ['content', 'embeds', 'poll', 'stickers'].some(key => payload[key] != null)) {
    throw new Error('Components V2 payload required.');
  }
  const components = payload.components.map(component => (component?.toJSON ? component.toJSON() : component));
  if (!fitV2(components)) {
    throw Object.assign(new Error('Components V2 payload is over the size limits.'), { code: 'COMPONENTS_TOO_LARGE' });
  }
  return { ...payload, components, flags: (payload.flags || 0) | MessageFlags.IsComponentsV2 };
}

async function obtainInput(choice, maxBytes, options = {}) {
  if (choice.kind === 'url') {
    // Only a selected loader place may use the known host's handshake. The
    // selected PlaceId is passed through; never reuse operator headers here.
    if (options.loaderPlace && scriptHost.isScriptHost(new URL(choice.url).hostname)) {
      // The existing host adapter otherwise silently substitutes a default ID.
      // Refuse rather than claiming a different place to the remote host.
      if (scriptHost.normalizeRobloxId(options.loaderPlace) !== options.loaderPlace)
        throw new Error('The selected PlaceId is unsupported by this host adapter.');
      const response = await scriptHost.fetchScriptHost(choice.url, maxBytes, {robloxId:options.loaderPlace});
      return {...response, name:'selected.lua'};
    }
    // `.obs` asked for an Obscura entry: a bare request only gets the decoy, so
    // read it the way `.get` does. When the host withholds the payload it still
    // hands out the bootstrap, and that is what there is to analyse.
    if (options.obscura && scriptHost.isScriptHost(new URL(choice.url).hostname)) {
      try {
        return await scriptHost.fetchScriptHost(choice.url, maxBytes, {
          headers: options.scriptHostHeaders, robloxId: options.scriptHostRobloxId,
        });
      } catch (error) {
        if (!error?.bootstrap) throw error;
        return {
          buffer: Buffer.from(error.bootstrap, 'utf8'),
          name: 'bootstrap.lua',
          obtained: 'bootstrap',
          refusal: { code: error.code, banner: error.banner || null },
        };
      }
    }
    return downloadFromUrl(choice.url, maxBytes, options);
  }
  if (choice.kind === 'code') {
    const buffer = Buffer.from(String(choice.code || ''), 'utf8');
    if (!buffer.length) throw new Error('The pasted source is empty.');
    if (buffer.length > maxBytes) throw new Error('The pasted source exceeds the size limit.');
    return { buffer, name: 'pasted-source.luau', pasted: true };
  }
  const attachment = choice.attachment;
  const name = validateFilename(attachment.name, options);
  if (Number(attachment.size) > maxBytes) throw new Error('The file exceeds the size limit.');
  const downloaded = await downloadFromUrl(attachment.url, maxBytes, options);
  return { buffer: downloaded.buffer, name };
}

/**
 * Send a processing status message using Components V2.
 */
// A submitted file that tries to delete, enumerate or exfiltrate files is
// recorded before anything analyses it: the operator needs the account and the
// file itself, and the analysis may be the step the file is designed to skip.
//
// The same record is written to the audit log, which is what makes the answer
// "who tried" survive the message: an alert in a channel can be missed, a JSON
// line on disk cannot be un-sent. See `audit-log.js`.
const auditLog = require('./audit-log').createAuditLog({
  filePath: process.env.AUDIT_LOG_PATH ? String(process.env.AUDIT_LOG_PATH).trim() : undefined,
  maxBytes: Number.parseInt(process.env.AUDIT_LOG_MAX_BYTES || '', 10) > 0
    ? Number.parseInt(process.env.AUDIT_LOG_MAX_BYTES, 10) : undefined,
});
const screenSubmittedSource = createHostileScreen({ config, audit: auditLog });

async function safeReply(message, payload) {
  return message.reply(withComponentsV2Flag(payload));
}

async function safeEdit(target, payload) {
  const v2 = withComponentsV2Flag(payload);
  if (target?.editable !== false) {
    try { return await target.edit(v2); }
    catch (error) {
      if (!target.channel?.send && !target.reply) throw error;
    }
  }
  if (target.channel?.send) return target.channel.send(v2);
  if (target.reply) return target.reply(v2);
  throw new Error('Target message is not editable and has no reply channel.');
}

async function safeReplyTarget(target, payload) {
  return target.reply(withComponentsV2Flag(payload));
}

async function safeChannelSend(channel, payload) {
  return channel.send(withComponentsV2Flag(payload));
}

/**
 * One line describing what each client shape got, for the refusal message.
 * Profile names and statuses only: no URLs, headers or response bodies.
 */
/**
 * Why `.get` failed, in the words that fit the step that failed.
 *
 * A fetch has several gates — URL, shape ladder, bootstrap, nonce, payload — and
 * a single "the request failed" hides which one answered. Every branch keeps the
 * evidence line, and a code with no wording of its own still shows the evidence
 * instead of dropping it.
 */
function getFailureText(error, lang) {
  const code = String(error?.code || '');
  const detail = describeGetAttempts(error?.attempts, error || {});
  if (code === 'GET_HTML') {
    return t('get_html_error', lang, { status: Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 ? error.httpStatus : 0 });
  }
  // The host naming its own reason outranks a generic refusal: `ua` means every
  // client shape was rejected, not that the body was empty.
  if (error?.hostError && ['GET_NO_SCRIPT', 'GET_REFUSED'].includes(code)) {
    return t('get_host_refused', lang, { code: error.hostError, detail });
  }
  if (code.startsWith('OBSCURA_ERR_')) {
    return t('get_handshake_refused', lang, { code: code.slice('OBSCURA_ERR_'.length).toLowerCase(), detail });
  }
  if (code === 'HAR_NO_MATCH') return t('get_har_no_match', lang, { detail: String(error?.detail || 'nothing') });
  if (code === 'HAR_INVALID') return t('get_har_invalid', lang);
  const handshake = {
    OBSCURA_NO_NONCE: 'get_no_nonce',
    OBSCURA_PAYLOAD_REFUSED: 'get_payload_refused',
    OBSCURA_NO_STUB: 'get_no_stub',
    OBSCURA_NONCE: 'get_handshake_request_failed',
    OBSCURA_PAYLOAD: 'get_handshake_request_failed',
  };
  if (Object.hasOwn(handshake, code)) return t(handshake[code], lang, { detail, code: code.toLowerCase() });
  const known = ['GET_UNSAFE_URL', 'GET_TOO_LARGE', 'GET_TIMEOUT', 'GET_REDIRECTS', 'GET_REFUSED', 'GET_NO_SCRIPT', 'GET_BLOCKED', 'GET_DECOY', 'GET_ENCODING', 'GET_DNS', 'GET_NETWORK'];
  return t(known.includes(code) ? `get_${code.toLowerCase()}` : 'get_failed', lang, { detail, code: code.toLowerCase() || 'no-code' });
}

/** True for a body that is a base64 text layer rather than Lua source. */
function looksBase64(buffer) {
  const text = String(buffer?.toString('utf8', 0, Math.min(buffer.length || 0, 8192)) || '').trim();
  if (text.length < 256) return false;
  // Lua source has words; a base64 layer has none.
  if (/\b(local|function|return|end|then|loadstring)\b/.test(text)) return false;
  return /^[A-Za-z0-9+/=\r\n]+$/.test(text);
}

function describeGetAttempts(attempts, error = {}) {
  if (!Array.isArray(attempts) || !attempts.length) return 'no attempts recorded';
  const describeStage = (stage) => {
    const where = [stage.stage, stage.variant].filter(Boolean).join(' ');
    const what = [stage.ok ? 'ok' : null, stage.reason || null, stage.err ? `err ${stage.err}` : null,
      stage.banner || null, Number.isFinite(stage.bytes) ? `${stage.bytes} B` : null].filter(Boolean).join(', ');
    return `${where}: ${what || 'failed'}`;
  };
  const parts = attempts.map((attempt) => {
    const outcome = attempt.status ? `HTTP ${attempt.status}` : String(attempt.reason || 'error');
    const detail = [
      attempt.reason && attempt.status ? attempt.reason : null,
      // The host's own refusal code is the only part that explains anything.
      attempt.hostError ? `host says ${attempt.hostError}` : null,
      attempt.cause ? `cause ${attempt.cause}` : null,
      attempt.contentType || null,
      Number.isFinite(attempt.bytes) ? `${attempt.bytes} B` : null,
    ].filter(Boolean).join(', ');
    const handshake = Array.isArray(attempt.stages) && attempt.stages.length
      ? ` [${attempt.stages.map(describeStage).join('; ')}]` : '';
    return `${attempt.profile}: ${outcome}${detail ? ` (${detail})` : ''}${handshake}`;
  });
  // The banner is the host's own sentence: without it, a refusal and a dumper
  // detection look the same in the reply.
  if (error && error.banner) parts.push(`banner: ${error.banner}`);
  return parts.join(', ').slice(0, 600);
}

async function sendProcessing(message, engine, filename, lang, queued = false) {
  const containers = buildProcessingContainer(engine, filename, lang, t, queued);
  return await safeReply(message, {
    components: containers.map((c) => c.toJSON()),
    allowedMentions: { parse: [] },
  }, queued ? t('job_queued', lang) : t('status_processing', lang, { engine }));
}

/**
 * Send a result message using Components V2, with optional output attachment.
 */
async function sendResult(channelOrMessage, result, lang, attachment) {
  const channel = channelOrMessage.channel || channelOrMessage;
  const requestedAttachments = attachment ? [attachment, ...(attachment.additional || [])] : [];
  const attachments = requestedAttachments.filter(item => /\.(?:lua|luau)$/i.test(String(item?.name || '')));
  if (attachments.length < requestedAttachments.length) {
    result.note = [result.note, 'Only Lua/Luau files are attached; non-Lua artifacts were omitted.']
      .filter(Boolean).join('\n\n');
  }
  const containers = buildResultContainer(result, lang, t, attachments.map(item => item.name));
  const resultPayload = withComponentsV2Flag({
    components: containers.map((c) => c.toJSON()),
    allowedMentions: { parse: [] },
  });

  if (attachments.length && channel?.send) {
    const files = attachments.map(item => ({ attachment: item.path, name: item.name }));
    const attachmentNames = attachments.map(item => item.name).join(', ');
    // A retry, if needed, keeps the same V2 file components and attachments.
    // Never send a content-only or embed message when Discord rejects V2.
    const combined = { ...resultPayload, files };
    try {
      let resultMessage;
      try {
        resultMessage = await safeChannelSend(channel, combined);
        await requireReportedAttachments(resultMessage, attachments.map(item => item.name));
      } catch {
        resultMessage = await safeChannelSend(channel, combined);
        await requireReportedAttachments(resultMessage, attachments.map(item => item.name));
      }
      if (typeof channelOrMessage.delete === 'function') await channelOrMessage.delete().catch(() => {});
      return resultMessage;
    } catch (error) {
      const diagnostic = `Could not attach **${attachmentNames}** (\`${discordErrorCode(error)}\`). Check permissions and file size.`;
      const message = await channel.send(textMessage(diagnostic));
      if (typeof channelOrMessage.delete === 'function') await channelOrMessage.delete().catch(() => {});
      return message;
    }
  }

  if (channelOrMessage.edit && channelOrMessage.editable !== false) return safeEdit(channelOrMessage, resultPayload);
  return safeReplyTarget(channelOrMessage, resultPayload);
}

/**
 * Send an error message using Components V2.
 */
async function offerSuggestion(message, suggestion) {
  const token = randomBytes(8).toString('hex');
  const lang = getUserLanguage(message.author.id);
  const containers = buildSuggestionContainer(suggestion, lang, t, token);
  const reply = await safeReply(message, {
    components: containers.map((container) => container.toJSON()),
    allowedMentions: { parse: [] },
  }, suggestion.question);
  const timer = setTimeout(() => pendingSuggestions.delete(token), SUGGESTION_TTL_MS);
  timer.unref?.();
  pendingSuggestions.set(token, {
    userId: message.author.id, messageId: reply?.id, channelId: message.channelId, lang,
    corrected: suggestion.corrected, message, expiresAt: Date.now() + SUGGESTION_TTL_MS, timer,
  });
}

async function handleSuggestion(interaction) {
  const customId = String(interaction?.customId || '');
  if (!interaction?.isButton?.() || !customId.startsWith('dym:')) return false;
  const parts = customId.split(':');
  const item = parts.length === 3 ? pendingSuggestions.get(parts[1]) : null;
  if (!item || Date.now() >= item.expiresAt || !['yes', 'no'].includes(parts[2]) ||
      interaction.user?.id !== item.userId || (item.messageId && interaction.message?.id !== item.messageId)) {
    const expiredLang = getUserLanguage(interaction.user?.id);
    await interaction.reply(textMessage(t('suggest_expired', expiredLang), {ephemeral: true}));
    return true;
  }
  pendingSuggestions.delete(parts[1]);
  clearTimeout(item.timer);
  const lang = item.lang || getUserLanguage(item.userId);
  const outcome = (kind, command = '') => {
    const containers = buildSuggestionOutcomeContainer(kind, lang, t, command);
    return { components: containers.map((container) => container.toJSON()), allowedMentions: { parse: [] } };
  };
  if (parts[2] === 'no') { await interaction.update(outcome('cancelled')); return true; }
  const command = item.corrected.split(/\s+/)[0];
  await interaction.update(outcome('running', command));
  const source = item.message;
  const shim = Object.create(Object.getPrototypeOf(source));
  Object.assign(shim, source, {
    content: item.corrected,
    reference: source?.reference ?? null,
    reply: async payload => interaction.followUp(withComponentsV2Flag(payload)),
  });
  await handleMessage(shim).catch(error => console.error('Suggested command failed:', error?.code || 'UNAVAILABLE'));
  return true;
}

async function sendError(target, messageText, lang, kind = null) {
  const containers = buildErrorContainer(messageText, lang, t, kind);
  const payload = {
    components: containers.map((c) => c.toJSON()),
    allowedMentions: { parse: [] },
  };
  if (target.edit) {
    return await safeEdit(target, payload, messageText);
  }
  return await safeReplyTarget(target, payload, messageText);
}

function selectionMessage(sourceMessage, choice, command, interactionMessage, input, detectionStartedAt, detection) {
  const selected = Object.create(Object.getPrototypeOf(sourceMessage));
  Object.assign(selected, sourceMessage, {
    content: choice.kind === 'url' ? `${command} ${choice.url}` : choice.kind === 'code' ? `${command}\n${choice.code}` : command,
    reference: null,
    attachments: choice.kind === 'attachment' ? { values: () => [choice.attachment] } : { values: () => [] },
    [SELECTION_INPUT]: { input, detectionStartedAt, detection },
    // Reuse the already-visible selection message instead of creating a second
    // processing message. The normal result path can still upload its file.
    reply: async payload => interactionMessage.edit(withComponentsV2Flag(payload)),
  });
  return selected;
}

/**
 * Page navigation for `.help`. Anyone may page through it: the content is the
 * same for every user, and the only thing that changes is which page is shown.
 */
async function handleHelpPage(interaction) {
  const customId = String(interaction?.customId || '');
  if (!interaction?.isButton?.() || !customId.startsWith('help-page:')) return false;
  const page = Number(customId.split(':')[1]);
  if (!Number.isInteger(page) || page < 0) {
    await interaction.deferUpdate().catch(() => {});
    return true;
  }
  const lang = getUserLanguage(interaction.user?.id);
  const containers = buildHelpContainer(lang, t, page);
  await interaction.update(withComponentsV2Flag({
    components: containers.map((container) => container.toJSON()),
    allowedMentions: { parse: [] },
  })).catch(async () => { await interaction.deferUpdate().catch(() => {}); });
  return true;
}

// Which dumper command each family button runs. A dumper observes behaviour,
// so it is a separate promise from deobfuscation and gets its own panel.
// MoonVeil is not here: its CLI is the family deobfuscator, and running it
// under a dumper button would have mislabelled recovered source as a trace.
const DUMPER_COMMANDS = new Map([
  ['dump', '.dump'],
  ['luraph', '.lph'],
  ['snowveil', '.snv'],
]);
const DUMPER_MATCHES = new Map([
  ['dump', () => true],
  ['luraph', (engineKey) => engineKey === 'luraph'],
  ['snowveil', (engineKey) => engineKey === 'snowveil'],
]);

function buildLoaderPicker(token, places, stage) {
  const menu = new StringSelectMenuBuilder().setCustomId(`loader:${token}`)
    .setPlaceholder('Choose a Place ID')
    .addOptions(places.map((p, i) => ({label:(p.name ? `${p.name} — ${p.placeId}` : `Place ${p.placeId}`).slice(0,100),
      description:p.name ? 'Experience name; exact sub-place name may differ' : 'Name unavailable', value:String(i)})));
  return [card({title:'Loader Cracker — choose a map', tone:'scan',
    blocks:[cardBlock('Analysis', `Found ${places.length} candidate place(s) via ${stage}. A candidate may not be reachable; results are unverified. Only the selected URL will be fetched.`)],
    rows:[new ActionRowBuilder().addComponents(menu)]})];
}

async function handleLoaderSelection(interaction) {
  const customId = String(interaction?.customId || '');
  if (!interaction?.isStringSelectMenu?.() || !/^loader:[a-f0-9]{24}$/.test(customId)) return false;
  const token = customId.slice(7), pending = pendingSelections.get(token);
  if (interaction.guildId !== config.guildId || !pending || pending.kind !== 'loader' || !pending.ready ||
      Date.now() >= pending.expiresAt || interaction.message?.id !== pending.statusId) {
    await interaction.reply(textMessage('This selection has expired.', {ephemeral:true})); return true;
  }
  if (interaction.user?.id !== pending.userId) {
    await interaction.reply(textMessage('Only the person who requested this loader can select a map.', {ephemeral:true})); return true;
  }
  if (devMode.pausedFor(interaction.user.id, config.ownerId)) {
    await interaction.reply(textMessage('The bot is temporarily paused.', {ephemeral:true})); return true;
  }
  try {
    if (interaction.user.id !== config.ownerId && accessStore.status(interaction.user.id).bannedUntil) {
      await interaction.reply(textMessage('You are temporarily banned from using this bot.', {ephemeral:true})); return true;
    }
  } catch { await interaction.reply(textMessage('Access check unavailable.', {ephemeral:true})); return true; }
  const value = interaction.values?.length === 1 ? interaction.values[0] : '';
  if (!/^(0|[1-9]\d*)$/.test(value) || !pending.places[Number(value)]) {
    await interaction.reply(textMessage('Invalid selection.', {ephemeral:true})); return true;
  }
  const place = pending.places[Number(value)];
  clearTimeout(pending.timer); pendingSelections.delete(token);
  await interaction.deferUpdate();
  const choice = {kind:'url', url:place.url};
  const selected = selectionMessage(pending.message, choice, '.loader', interaction.message,
    undefined, pending.detectionStartedAt, undefined);
  selected[SELECTION_INPUT].loaderPlace = place;
  await handleMessage(selected);
  return true;
}

/** Show a panel in place of the message that carries it. */
async function showPanel(interaction, containers) {
  const payload = withComponentsV2Flag({
    components: containers.map((container) => container.toJSON()),
    allowedMentions: { parse: [] },
  });
  await interaction.update(payload).catch(async () => {
    await interaction.deferUpdate().catch(() => {});
  });
}

/** Consume the pending selection and run `command` against the exact bytes. */
async function runSelected(pending, token, command, interaction) {
  pendingSelections.delete(token);
  clearTimeout(pending.timer);
  await interaction.deferUpdate();
  const selected = selectionMessage(pending.message, pending.choice, command, interaction.message,
    pending.input, pending.detectionStartedAt, pending.detection);
  await handleMessage(selected);
}

async function handleLuraphVersionSelection(interaction) {
  const customId = String(interaction?.customId || '');
  const parts = customId.split(':');
  if (!interaction?.isButton?.() || parts.length !== 3 || parts[0] !== 'lurp-version') return false;
  const [, token, encodedVersion] = parts;
  const version = encodedVersion.replace('-', '.');
  const pending = pendingSelections.get(token);
  if (!pending || pending.kind !== 'lurp-version' || !pending.ready || Date.now() >= pending.expiresAt ||
      interaction.guildId !== config.guildId || interaction.message?.id !== pending.statusId) {
    await interaction.reply(textMessage('This Luraph selection has expired.', {ephemeral:true})); return true;
  }
  if (interaction.user?.id !== config.ownerId || interaction.user?.id !== pending.userId) {
    await interaction.reply(textMessage('Only the bot owner can use the Luraph panel.', {ephemeral:true})); return true;
  }
  if (!isLuraphVersionSelectable(pending.detectedVersion, version)) {
    await interaction.reply(textMessage('That Luraph version is unavailable for this sample.', {ephemeral:true})); return true;
  }
  pendingSelections.delete(token); clearTimeout(pending.timer);
  await interaction.deferUpdate();
  const command = selectionMessage(pending.message, pending.choice, '.lph', interaction.message,
    pending.input, undefined, undefined);
  command[SELECTION_INPUT] = {input:pending.input, luraphVersion:version};
  await handleMessage(command);
  return true;
}

async function handleObfuscatorSelection(interaction) {
  const customId = String(interaction?.customId || '');
  if (!interaction?.isButton?.() || !/^(?:deobf-select|detect-deobf|deobf-method|deobf-dumper|dump-identity):/.test(customId)) return false;
  if (interaction.guildId !== config.guildId) {
    await interaction.reply(textMessage('This server is not authorized.', {ephemeral: true}));
    return true;
  }
  const parts = customId.split(':');
  const [prefix, token, requested] = parts;
  const pending = parts.length === 3 ? pendingSelections.get(token) : null;
  if (pending && Date.now() >= pending.expiresAt) {
    clearTimeout(pending.timer);
    pendingSelections.delete(token);
  }
  const onPicker = prefix === 'deobf-select' || prefix === 'detect-deobf';
  // A picker button must belong to this pending's kind; the later panels carry
  // no engine of their own, so they only require that one was chosen.
  const wrongPicker = onPicker && (prefix === 'detect-deobf'
    ? pending?.kind !== 'detect' || requested !== 'auto'
    : pending?.kind === 'detect');
  if (!pending || Date.now() >= pending.expiresAt || (pending.statusId && interaction.message?.id !== pending.statusId) ||
      wrongPicker || (prefix === 'dump-identity' ? pending.kind !== 'dump-identity' : pending.kind === 'dump-identity' || (!onPicker && !pending.toolKey))) {
    await interaction.reply(textMessage(t('detect_select_expired', getUserLanguage(interaction.user?.id)), {ephemeral: true}));
    return true;
  }
  if (interaction.user?.id !== pending.userId) {
    await interaction.reply(textMessage(t('detect_select_owner', pending.lang), {ephemeral: true}));
    return true;
  }
  // A button is a command: while the bot is parked, the picker answers with the
  // same notice a typed command gets instead of starting an engine.
  try {
    const paused = devMode.pausedFor(interaction.user?.id, config.ownerId);
    if (paused) {
      clearTimeout(pending.timer); pendingSelections.delete(token);
      await interaction.reply(textMessage(t('maintenance_paused', pending.lang), {ephemeral: true}));
      return true;
    }
  } catch {
    // An unreadable state file must not take the picker down with it.
  }
  try {
    if (interaction.user.id !== config.ownerId && accessStore.status(interaction.user.id).bannedUntil) {
      clearTimeout(pending.timer); pendingSelections.delete(token);
      await interaction.reply(textMessage('You are temporarily banned from using this bot.', {ephemeral:true}));
      return true;
    }
  } catch (error) {
    await interaction.reply(textMessage(accessFailure(error), {ephemeral:true}));
    return true;
  }
  if ((pending.kind === 'detect' || pending.kind === 'dump-identity') && !pending.ready) {
    await interaction.reply(textMessage(t('detect_select_busy', pending.lang), {ephemeral: true}));
    return true;
  }

  if (prefix === 'dump-identity') {
    if (!DUMP_IDENTITIES.some(([value]) => value === requested)) {
      await interaction.reply(textMessage(t('detect_select_expired', pending.lang), {ephemeral: true}));
      return true;
    }
    const opts = pending.dumpOptions;
    const flags = [opts.trace && '--trace', opts.exploreEvents && '--explore', opts.dumpCompat && '--compat',
      opts.profile && `--profile=${opts.profile}`, opts.scheduler && `--scheduler=${opts.scheduler}`].filter(Boolean);
    await runSelected(pending, token, `.dump --executor=${requested} ${flags.join(' ')}`.trim(), interaction);
    return true;
  }

  if (onPicker) {
    const toolKey = requested === 'auto' ? pending.recommendedTool : requested;
    if (!TOOL_COMMAND_FOR_KEY.has(toolKey)) {
      await interaction.reply(textMessage(t('detect_select_expired', pending.lang), {ephemeral: true}));
      return true;
    }
    if (pending.exfFlags?.length && toolKey !== 'exfuscator') {
      await sendError(interaction.message, 'ExFuscator cleanup options require the ExFuscator engine.', pending.lang);
      return true;
    }
    // The engine is chosen; the promise is not. Ask what to do with it before
    // running anything.
    pending.toolKey = toolKey;
    const family = pending.detection?.candidates?.[0]?.family || null;
    await showPanel(interaction, buildMethodContainer({
      lang: pending.lang, t, token, engineKey: toolKey, family,
    }));
    return true;
  }

  if (prefix === 'deobf-method') {
    if (requested === 'back') {
      pending.toolKey = null;
      await showPanel(interaction, buildObfuscatorSelectionContainer(
        pending.detection, pending.lang, t, token, pending.recommendedTool));
      return true;
    }
    if (requested === 'dumper') {
      await showPanel(interaction, buildDumperContainer({ lang: pending.lang, t, token, engineKey: pending.toolKey }));
      return true;
    }
    if (requested !== 'deobf') {
      await interaction.reply(textMessage(t('detect_select_expired', pending.lang), {ephemeral: true}));
      return true;
    }
    const command = TOOL_COMMAND_FOR_KEY.get(pending.toolKey) + (pending.exfFlags?.length ? ' ' + pending.exfFlags.join(' ') : '');
    await runSelected(pending, token, command, interaction);
    return true;
  }

  // A dumper: generic, or the one that belongs to this engine.
  const matches = DUMPER_MATCHES.get(requested);
  if (!matches || !DUMPER_COMMANDS.has(requested) || !matches(pending.toolKey)) {
    await interaction.reply(textMessage(t('detect_select_expired', pending.lang), {ephemeral: true}));
    return true;
  }
  await runSelected(pending, token, DUMPER_COMMANDS.get(requested), interaction);
  return true;
}

async function handleMessage(message) {
  if (message.author.bot || !allowed(message)) return;
  // `.ping` measures how long the whole reply took, so the clock starts here.
  const receivedAt = Date.now();

  const content = String(message.content || '').trim();
  // `.audit [n]` — the owner's view of the trail: who submitted what, which upload
  // was refused as hostile, and which files were deleted. Owner only, because the
  // records name accounts and quote message text.
  const auditCommand = /^\.audit(?:\s+(\d{1,3}))?\s*$/i.exec(content);
  if (auditCommand) {
    if (message.author.id !== config.ownerId) {
      await safeReply(message, textMessage('Only the bot owner can read the audit log.'));
      return;
    }
    const wanted = Math.max(1, Math.min(100, Number.parseInt(auditCommand[1] || '20', 10) || 20));
    const events = auditLog.tail(wanted);
    const stats = auditLog.stats();
    if (events.length === 0) {
      await safeReply(message, textMessage(`No audit events yet. The log is written to \`${stats.path}\`; mount a volume there or set AUDIT_LOG_PATH to a persistent directory.`));
      return;
    }
    const text = events.map(event => require('./audit-log').formatEvent(event)).join('\n');
    const body = text.length <= 1700 ? text : `${text.slice(text.length - 1700)}`;
    await safeReply(message, textMessage(`Audit log: \`${stats.path}\` (${stats.bytes} bytes, last ${events.length})\n\`\`\`\n${body}\n\`\`\``));
    return;
  }
  const accessCommand = parseAccessCommand(content);
  const monitorCommand = /^\.(unmonitoring|monitoring)\s*$/i.exec(content);
  // Ignore ordinary chat, but enforce bans for every recognized bot command.
  const recognized = Boolean(accessCommand || monitorCommand || LEG_COMMAND.test(content) || parseCommand(content)
    || /^\.(?:set-up|update|cd)\b/i.test(content) || suggestionFor(content));
  if (recognized) {
    try {
      if (message.author.id !== config.ownerId && accessStore.status(message.author.id).bannedUntil) {
        await safeReply(message, textMessage('You are temporarily banned from using this bot.'));
        return;
      }
    } catch (error) {
      await safeReply(message, textMessage(accessFailure(error)));
      return;
    }
    // A block from the abuse guard stops every command, including the
    // informational ones: the account is being refused, not rate-limited. A
    // broken guard file must not take the whole bot down, so it is reported
    // and skipped instead of refusing everyone.
    if (message.author.id !== config.ownerId) {
      let guardState = null;
      try { guardState = abuseGuard.blocked(message.author.id); }
      catch { console.warn('Abuse guard state could not be read; commands continue until it is restored.'); }
      if (guardState?.blocked) {
        await safeReply(message, guardBlockedNotice(guardState, message, getUserLanguage(message.author.id)));
        return;
      }
    }
    // `.dev on` parks the bot: a recognised command from anyone but the owner is
    // answered with the notice and stops here, before any download, engine or
    // queue slot is touched. The owner keeps working, because the same switch is
    // how the bot is brought back.
    let paused = null;
    try { paused = devMode.pausedFor(message.author.id, config.ownerId); }
    catch { console.warn('Development-mode state could not be read; commands continue until it is restored.'); }
    if (paused) {
      await safeReply(message, textMessage(t('maintenance_paused', getUserLanguage(message.author.id), {
        since: Math.floor(paused.since / 1000),
      })));
      return;
    }
  }
  if (monitorCommand) {
    const admin = message.author.id === config.ownerId || message.member?.permissions?.has('Administrator') === true;
    if (!admin) { await safeReply(message, textMessage('Only the bot owner or server administrators can change monitoring.')); return; }
    const enabled = monitorCommand[1].toLowerCase() === 'monitoring';
    try {
      accessStore.setMonitorEnabled(enabled);
      if (!enabled) attachmentMonitor.clear();
      await safeReply(message, textMessage(enabled ? 'Monitoring enabled for the configured user.' : 'Monitoring disabled; cached attachments were discarded.'));
    } catch (error) { await safeReply(message, textMessage(accessFailure(error))); }
    return;
  }
  if (accessCommand) {
    const admin = message.author.id === config.ownerId || message.member?.permissions?.has('Administrator') === true;
    if (!admin) { await safeReply(message, textMessage('Only the bot owner or server administrators can manage access.')); return; }
    if (accessCommand.error) {
      await safeReply(message, textMessage('Usage: .premium everyone|@member 1h|1d|1w (or day/week/hour); .premium everyone|@member off; .ban @member 1h|1d|1w; .unban @member. Maximum duration: 365 days.'));
      return;
    }
    if (accessCommand.action === 'ban' && accessCommand.target === config.ownerId) {
      await safeReply(message, textMessage('The bot owner cannot be banned.')); return;
    }
    try {
      const expiry = accessStore.apply(accessCommand);
      const subject = accessCommand.target === 'everyone' ? 'everyone' : `user ${accessCommand.target}`;
      const text = accessCommand.action === 'unban' ? `Bot ban removed for ${subject}.` :
        accessCommand.remove ? `Individual premium grant removed for ${subject}. An active everyone grant still applies.` :
        `${accessCommand.action === 'ban' ? 'Bot ban' : 'Premium'} granted to ${subject} until <t:${Math.floor(expiry / 1000)}:F>.`;
      const accessLang = getUserLanguage(message.author?.id);
      // The same card as the abuse guard: an administrator's ban reads like a
      // case, not like a log line, and both sides quote the same reference.
      const at = Date.now();
      const isBan = accessCommand.action === 'ban';
      const removed = accessCommand.action === 'unban' || accessCommand.remove;
      const targetId = accessCommand.target === 'everyone' ? null : accessCommand.target;
      const member = targetId ? message?.guild?.members?.cache?.get?.(targetId)?.user || null : null;
      await safeReply(message, caseMessage({
        title: accessCommand.action === 'unban' ? t('case_title_unbanned', accessLang)
          : isBan ? t('case_title_banned', accessLang)
            : removed ? t('case_title_premium_removed', accessLang) : t('case_title_premium', accessLang),
        tone: accessCommand.action === 'unban' || (!isBan && !removed) ? 'done' : 'fail',
        user: { name: member?.username || accessCommand.target, id: targetId },
        avatarUrl: typeof member?.displayAvatarURL === 'function'
          ? member.displayAvatarURL({ extension: 'png', size: 128 })
          : null,
        caseId: caseId({
          userId: accessCommand.target,
          reason: accessCommand.action,
          at,
          strike: 0,
          action: accessCommand.remove ? 'remove' : 'apply',
        }),
        moderator: message?.author?.username || (message?.author?.id ? `\`${message.author.id}\`` : null),
        date: at,
        extraRows: removed ? [] : [{ label: t('case_row_expires', accessLang), value: `<t:${Math.floor(expiry / 1000)}:F>` }],
        reason: {
          title: t('case_reason', accessLang),
          body: isBan ? t('case_access_ban', accessLang)
            : t('case_access_premium', accessLang),
        },
        note: {
          title: t('case_note', accessLang),
          body: `${text}${isBan && !removed ? `\n${t('case_access_lift', accessLang)}` : ''}`,
        },
        id: targetId,
        footer: message?.client?.user?.username || null,
      }));
    } catch (error) { await safeReply(message, textMessage(accessFailure(error))); }
    return;
  }

  if (/^\.set-up\s*$/i.test(String(message.content || '').trim())) { await setup.prompt(message); return; }
  const cdCommand = /^\.cd(?:\s+(\S+))?\s*$/i.exec(String(message.content || '').trim());
  if (cdCommand) {
    // Owner only: this changes the rate every other account is held to.
    if (message.author.id !== config.ownerId) return;
    const raw = cdCommand[1];
    if (raw === undefined) {
      const source = cooldown.isOverridden() ? 'set by .cd' : 'the configured default';
      await safeReply(message, textMessage(`Cooldown is ${cooldown.describe()} (${source}).\nUse \`.cd <seconds>\` to change it, or \`.cd off\` to disable it.`));
      return;
    }
    const applied = cooldown.setSeconds(raw);
    if (!applied.ok) {
      await safeReply(message, textMessage('Cooldown must be a whole number of seconds between 0 and 3600, or `off`.'));
      return;
    }
    const scope = applied.ms === 0
      ? 'Cooldown is now off for every account except the owner.'
      : `Cooldown is now ${cooldown.describe()} for every account except the owner.`;
    await safeReply(message, textMessage(`${scope}\nIt applies to tool runs and stays until the bot restarts or you change it again.`));
    return;
  }
  if (/^\.update\s*$/i.test(String(message.content || '').trim())) {
    if (message.author.id !== config.ownerId) return;
    try {
      const result = await announceOnce(message.client, config.guildId);
      const messages = {
        posted: 'The current update was posted in the updates channel.',
        updated: 'The current update replaced the previous announcement.',
        'already-posted': 'The current update is already present in the updates channel.',
        'no-unique-channel': 'No unique updates channel was found. Set UPDATES_CHANNEL_ID or create one text channel named updates.',
        'invalid-channel-id': 'UPDATES_CHANNEL_ID is invalid. Set it to the Discord channel ID.',
        'ambiguous-replacement': 'Multiple previous announcements matched; no message was changed.',
        'no-release-notes': 'Release notes are missing or invalid.',
        'no-user': 'Discord is not ready yet. Try again shortly.',
      };
      await safeReply(message, textMessage(messages[result.status] || 'Announcement status is unavailable.'));
    } catch (error) {
      console.error('Deployment announcement failed:', discordErrorCode(error, 'DISCORD_REQUEST_FAILED'));
      await safeReply(message, textMessage('Could not post the update. Check channel permissions and Railway logs.'));
    }
    return;
  }


  // Avoid synchronous preference reads for ordinary chat messages.
  const legMatch = String(message.content || '').trim().match(LEG_COMMAND);
  const parsed = legMatch ? null : parseCommand(message.content);
  if (!legMatch && !parsed) {
    const suggestion = suggestionFor(message.content);
    if (suggestion) await offerSuggestion(message, suggestion);
    return;
  }
  const lang = getUserLanguage(message.author.id);

  // ---- .leg en - language preference ----
  if (legMatch) {
    const code = (legMatch[1] || '').toLowerCase();
    if (!code || !isSupportedLanguage(code)) {
      const containers = buildLanguageInvalidContainer(lang, t);
      await safeReply(message, {
        components: containers.map((c) => c.toJSON()),
        allowedMentions: { parse: [] },
      });
      return;
    }
    setUserLanguage(message.author.id, code);
    const newLang = getUserLanguage(message.author.id);
    const containers = buildLanguageConfirmationContainer(newLang, t, code);
    await safeReply(message, {
      components: containers.map((c) => c.toJSON()),
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (parsed.kind === 'decor') {
    await decorator.prompt(message);
    return;
  }

  if (parsed.kind === 'invalid') {
    await sendError(message, parsed.message, lang, 'command');
    // Repeated malformed commands are the parser being probed, not a typo; the
    // warning is the answer once the threshold is crossed.
    await recordAbuse(message, 'invalid-command', lang);
    return;
  }

  if (parsed.kind === 'tool' && parsed.command === '.lurp' && message.author.id !== config.ownerId) {
    await sendError(message, 'The Luraph panel is currently restricted to the bot owner.', lang, 'permission');
    return;
  }

  // Every recognised command counts toward a flood. A violation ends here: the
  // guard's notice is the reply, so the burst never reaches an engine.
  if (await recordAbuse(message, 'flood', lang)) return;

  if (parsed.kind === 'ping') {
    await safeReply(message, cardMessage(buildPingContainer(measurePing({
      client: message.client,
      receivedAt,
      queue: jobQueue,
    }), lang, t, formatDuration)));
    return;
  }

  if (parsed.kind === 'status') {
    await safeReply(message, cardMessage(buildStatusContainer(buildStatusReport(), lang, t)));
    return;
  }

  // ---- .dev on|off|status - the bot-wide pause ----
  if (parsed.kind === 'dev') {
    if (message.author.id !== config.ownerId) { await sendError(message, t('dev_owner_only', lang), lang, 'permission'); return; }
    if (parsed.error) { await sendError(message, t('dev_usage', lang), lang); return; }
    try {
      if (parsed.action === 'status') {
        const state = devMode.status();
        await safeReply(message, textMessage(state.enabled
          ? t('dev_status_on', lang, { by: state.by || 'unknown', since: Math.floor(state.since / 1000) })
          : t('dev_status_off', lang)));
        return;
      }
      const state = devMode.set(parsed.action === 'on', message.author.id);
      await safeReply(message, textMessage(state.enabled
        ? t('dev_enabled', lang, { since: Math.floor(state.since / 1000) })
        : t('dev_disabled', lang)));
    } catch (error) {
      await safeReply(message, textMessage(accessFailure(error)));
    }
    return;
  }

  if (parsed.kind === 'guard') {
    const admin = message.author.id === config.ownerId || message.member?.permissions?.has('Administrator') === true;
    if (!admin) { await sendError(message, t('guard_admin_only', lang), lang, 'permission'); return; }
    if (parsed.error) { await sendError(message, t('guard_usage', lang), lang); return; }
    try {
      if (parsed.action === 'reset') {
        const result = abuseGuard.reset(parsed.target);
        await safeReply(message, textMessage(t('guard_lifted', lang, {
          subject: `\`${parsed.target}\``,
          existed: result.existed ? 'yes' : 'no',
        })));
        return;
      }
      if (parsed.target) {
        const state = abuseGuard.status(parsed.target);
        const blocked = abuseGuard.blocked(parsed.target);
        const stateText = blocked.permanent
          ? t('guard_state_permanent', lang)
          : blocked.blocked ? t('guard_state_muted', lang, { duration: formatDuration(blocked.remainingMs) })
            : t('guard_state_clear', lang);
        const strike = Math.max(1, state.strikes || blocked.strike || 1);
        const onRecord = Boolean(state.strikes || blocked.blocked);
        const subject = message?.guild?.members?.cache?.get?.(parsed.target)?.user || null;
        await safeReply(message, caseMessage({
          title: t('case_title_status', lang),
          tone: blocked.permanent ? 'fail' : blocked.blocked ? 'warn' : 'done',
          user: { name: subject?.username || parsed.target, id: parsed.target },
          avatarUrl: typeof subject?.displayAvatarURL === 'function'
            ? subject.displayAvatarURL({ extension: 'png', size: 128 })
            : null,
          caseId: caseId({ userId: parsed.target, reason: state.reason || '', at: 0, strike, action: 'status' }),
          reason: {
            title: t('case_reason', lang),
            body: onRecord ? guardReasonText(state.reason, lang) : t('case_no_strikes', lang),
          },
          note: {
            title: t('case_note', lang),
            body: onRecord
              ? t('guard_status_entry', lang, {
                subject: `\`${parsed.target}\``,
                strike,
                state: stateText,
                reason: guardReasonText(state.reason, lang),
              })
              : t('guard_status_clear', lang, { subject: `\`${parsed.target}\`` }),
          },
          id: parsed.target,
          footer: message?.client?.user?.username || null,
        }));
        return;
      }
      const summary = abuseGuard.summary();
      await safeReply(message, cardMessage([card({
        title: t('card_title_guard', lang),
        tone: 'warn',
        facts: [
          cardFact(t('card_row_tracked', lang), String(summary.tracked)),
          cardFact(t('card_row_blocked', lang), String(summary.muted)),
          cardFact(t('card_row_permanent', lang), String(summary.permanent)),
        ],
        blocks: [cardBlock(t('card_block_summary', lang), t('guard_status_summary', lang, {
          tracked: summary.tracked,
          muted: summary.muted,
          permanent: summary.permanent,
        }))],
      })]));
    } catch { await sendError(message, t('guard_storage_error', lang), lang); }
    return;
  }

  // Informational commands never download or execute source.
  if (parsed.kind === 'help' || parsed.kind === 'support') {
    // The command list is longer than one message may carry, so it is paged
    // rather than truncated; `.help 2` jumps straight to a page.
    const containers = parsed.kind === 'help'
      ? buildHelpContainer(lang, t, parsed.page || 0)
      : buildSupportContainer(lang, t);
    await safeReply(message, {
      components: containers.map((c) => c.toJSON()),
      allowedMentions: { parse: [] },
    }, containers[0].toJSON().components.map(c => c.content || '').filter(Boolean).join('\n'));
    return;
  }

  // Emoji maintenance is an owner action: it changes the application, not a
  // user's request, and a wrong pack would be visible to every reply.
  if (parsed.kind === 'emojis') {
    if (message.author.id !== config.ownerId) {
      await sendError(message, t('emojis_owner_only', lang), lang, 'permission');
      return;
    }
    const request = parseEmojiArgs(parsed.argument);
    const canManage = (member) => member?.permissions?.has?.('ManageGuildExpressions')
      || member?.permissions?.has?.('ManageEmojisAndStickers') || false;
    const managesExpressions = canManage(message.member);
    const botCanManage = canManage(message.guild?.members?.me);
    let report;
    try {
      let packBytes = null;
      if (['add', 'prune', 'replace'].includes(request.action) && !request.source) {
        const attachment = message.attachments?.first?.();
        // The deployment's own input limit decides, not a guess about the
        // client: an attachment the bot will refuse must not be downloaded.
        if (attachment && Number(attachment.size) > config.maxInputBytes) {
          throw Object.assign(new Error('The pack is over the input limit.'), { code: 'EMOJI_PACK_TOO_BIG' });
        }
        if (attachment) packBytes = Buffer.from(await (await fetch(attachment.url)).arrayBuffer());
      }
      report = await runEmojiCommand({
        ...request,
        folder: request.folder || '',
        guild: message.guild || null,
        requiresManage: managesExpressions,
        packBytes,
        token: config.token,
        githubToken: config.githubToken,
        packPath: config.emojiPackPath,
        maxBytes: config.maxInputBytes,
        // The application id is the bot's own user id; `message.client` is the
        // gateway client, so the handler needs no extra wiring.
        applicationId: message.client?.application?.id || message.client?.user?.id || config.clientId || '',
      });
    } catch (error) {
      // Never let a failure read as "nothing to change".
      report = { ...request, error: error.code || 'EMOJI_FAILED', errorDetail: error.detail || '' };
    }
    // A pack change is only real once the builders can see it: write the map and
    // drop the cache, so this upload is used by the very next message. A server
    // result is merged, never substituted: the guild map by itself would drop
    // the application emojis that still render in DMs and in other guilds.
    if (!report.error && !report.reason && report.map) {
      try {
        if (request.scope === 'server') require('./icons').mergeMap(report.map, { overwrite: true });
        else require('./icons').saveMap(report.map);
      } catch { /* a read-only image keeps the old map */ }
    }
    if (request.scope === 'server' && request.action !== 'list' && !report.reason) {
      // Two separate permissions: the person may do it, and the bot must be able
      // to do it. Naming the missing one saves a round trip.
      if (!managesExpressions) report = { ...report, error: 'EMOJI_PERMISSION' };
      else if (!botCanManage) report = { ...report, error: 'EMOJI_BOT_PERMISSION' };
    }
    const containers = buildEmojiContainer(report, lang, t);
    await safeReply(message, {
      components: containers.map((container) => container.toJSON()),
      allowedMentions: { parse: [] },
    }, containers[0].toJSON().components.map((component) => component.content || '').filter(Boolean).join('\n'));
    return;
  }

  // ---- Deobfuscation commands ----
  if (parsed.kind !== 'get' && !isToolCommand(parsed.command)) return;
  if (config.disableEnvLogger && ['dump','goofyenv','namelogger'].includes(parsed.tool?.key)) {
    await sendError(message, 'Environment logger is disabled by the server operator.', lang); return;
  }

  if (setup.isRunning()) { await sendError(message, t('setup_busy', lang), lang, 'busy'); return; }
  if (activeUsers.has(message.author.id) || resolvingUsers.has(message.author.id)) {
    await sendError(message, t('job_active', lang), lang, 'busy'); return;
  }
  const remaining = remainingCooldown(message);
  if (remaining > 0) { await sendError(message, t('cooldown', lang, { seconds: Math.ceil(remaining / 1000) }), lang, 'busy'); return; }
  if (resolvingUsers.size >= config.maxQueuedJobs + 1) { await sendError(message, t('queue_full', lang), lang, 'busy'); return; }
  resolvingUsers.add(message.author.id);
  let choice;
  let repliedMessage = null;
  try {
    if (parsed.kind === 'get') {
      const attachments = Array.from(message.attachments?.values?.() || []);
      // A capture is allowed here and nowhere else: it is how a response gets in
      // when the host refuses this bot but not the user's own browser.
      const capture = attachments.length === 1 && /\.(har|json)$/i.test(String(attachments[0].name || ''))
        ? attachments[0] : null;
      let url = parsed.url;
      if (!url && message.reference) {
        const replied = await fetchReplySource(message);
        const fromReply = replied ? require('./input-source').firstUrl(replied.content) : null;
        if (fromReply) url = fromReply;
      }
      if (!url || (attachments.length && !capture)) throw new Error(t('get_usage', lang));
      choice = { kind: 'url', url, capture };
    } else {
      repliedMessage = await fetchReplySource(message);
      choice = resolveInputChoice(message, parsed, repliedMessage);
    }
  } catch (error) {
    await sendError(message, parsed.kind === 'get' ? t('get_usage', lang) : error.message, lang,
      parsed.kind === 'get' ? 'fetch' : 'input');
    return;
  } finally { resolvingUsers.delete(message.author.id); }

  // Setup deletes the original channels; do not start a job while it runs.
  // Recheck after asynchronous reply-source lookup to close the race.
  if (setup.isRunning()) { await sendError(message, t('setup_busy', lang), lang, 'busy'); return; }

  // Concurrency / cooldown guards.
  if (activeUsers.has(message.author.id)) {
    await sendError(message, t('job_active', lang), lang, 'busy');
    return;
  }
  if (lastStarted.size > 1000) {
    const cutoff = Date.now() - Math.max(currentCooldownMs() * 4, 60000);
    for (const [userId, startedAt] of lastStarted) if (startedAt < cutoff) lastStarted.delete(userId);
    // Never evict an unexpired cooldown merely to meet a size cap.
  }
  // Access may change while a reply or URL is being resolved.
  try {
    if (message.author.id !== config.ownerId && accessStore.status(message.author.id).bannedUntil) {
      await sendError(message, 'You are temporarily banned from using this bot.', lang, 'permission'); return;
    }
  } catch (error) { await sendError(message, accessFailure(error), lang); return; }
  // Recheck after async source resolution; another job can have started.
  const remainingAfterLookup = remainingCooldown(message);
  if (remainingAfterLookup > 0) {
    await sendError(message, t('cooldown', lang, { seconds: Math.ceil(remainingAfterLookup / 1000) }), lang, 'busy');
    return;
  }

  const ticket = jobQueue.reserve();
  if (!ticket) { await sendError(message, t('queue_full', lang), lang, 'busy'); return; }
  activeUsers.add(message.author.id);
  lastStarted.set(message.author.id, Date.now());

  // .deobf detects before offering a choice; other commands have fixed keys.
  let toolKey = parsed.tool.key;

  let status;
  let tempDir;
  // Coarse pipeline stage, used only to label an unexpected failure.
  let stage = 'receive';
  let engineStartedAt;
  let inputSize;
  let hasSlot = !ticket.queued;
  try {
    // Send Components V2 processing message.
    const displayEngine = parsed.command === '.deobf' ? 'Auto-detect' : parsed.tool.label;
    const submittedName = choice.kind === 'attachment' ? choice.attachment.name : choice.kind === 'code' ? 'pasted-source.luau' : 'input';
    status = await sendProcessing(message, displayEngine, submittedName, lang, ticket.queued);
    if (ticket.queued) {
      hasSlot = await ticket.ready;
      if (!hasSlot) { await sendError(status, t('queue_expired', lang), lang, 'busy'); return; }
      if (typeof status.edit === 'function') {
        const processing = buildProcessingContainer(displayEngine, submittedName, lang, t);
        status = await safeEdit(status, { components: processing.map(c => c.toJSON()), allowedMentions: { parse: [] } }, t('status_processing', lang, { engine: displayEngine }));
      }
    }
    // The processing message is the only progress the user gets: it is edited in place as
    // the job moves through its steps, and the final result replaces it. Edits are
    // throttled and never awaited by the pipeline, so a slow edit cannot slow a job.
    const progress = createStageReporter({
      status, engine: displayEngine, filename: submittedName, toolKey, t,
      onError: (error) => console.warn(`[${toolKey}] progress edit failed: ${error?.code || error?.message || 'unknown'}`),
    });
    // A queued request must not start after an administrator bans its user.
    if (message.author.id !== config.ownerId && accessStore.status(message.author.id).bannedUntil) {
      await sendError(status, 'You are temporarily banned from using this bot.', lang, 'permission'); return;
    }
    lastStarted.set(message.author.id, Date.now());

    if (parsed.kind === 'get') {
      const maxBytes = Math.min(config.maxInputBytes, config.maxOutputBytes);
      // A host that only answers a real game client needs more than one request
      // shape; everything else keeps the single-request path.
      let host;
      try { host = new URL(choice.url).hostname; } catch { host = null; }
      let response;
      let captureNote = null;
      if (choice.capture) {
        // Nothing is fetched from the asked-for host: the body comes out of the
        // capture the user made, so the host sees exactly one request — theirs.
        // Read through the module object, so the downloader can be swapped in a test.
        const upload = await require('./download').fetchRobloxUrl(choice.capture.url, config.maxInputBytes);
        const harText = upload.buffer.toString('utf8');
        const found = extractFromHar(harText, choice.url);
        if (!found) {
          throw Object.assign(new Error('no entry for that URL in the capture'), {
            code: 'HAR_NO_MATCH',
            detail: listUrls(harText).join(', ') || 'the file holds no HTTP entries',
          });
        }
        captureNote = t('get_har_note', lang, {
          name: String(choice.capture.name || 'capture.har').slice(0, 80),
          status: found.status,
          entry: `${(() => { try { const u = new URL(found.entryUrl); return `${u.hostname}${u.pathname}`; } catch { return 'entry'; } })()}`.slice(0, 90),
        });
        response = { buffer: found.buffer, status: found.status, captured: true };
      } else if (parsed.raw) {
        // Exactly the bytes the URL answers with: no ladder, no handshake, no
        // interpretation. For a gated host this is the bootstrap it hands out.
        response = await require('./download').fetchRobloxUrl(choice.url, maxBytes);
      } else if (scriptHost.isScriptHost(host)) {
        tempDir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'obscura-get-'));
        await fs.promises.chmod(tempDir,0o700);
        try {
          const fetched=await require('./obscura-fetcher').fetchLoader(choice.url,{dir:tempDir,
            timeoutMs:Math.min(config.processTimeoutMs||30000,30000),maxBytes,scriptKey:parsed.scriptKey||'',env:process.env});
          response={buffer:fetched.buffer,status:fetched.status,obscuraFetch:fetched.manifest};
        } catch {
          // Preserve the established, bounded request ladder if the extended
          // loader flow is unavailable or the service only serves a bootstrap.
          response=await scriptHost.fetchScriptHost(choice.url,maxBytes,{headers:config.scriptHostHeaders,robloxId:config.scriptHostRobloxId});
          response.obscuraFetcherFallback=true;
        }
      } else {
        response = scriptHost.isScriptHost(host)
          ? await scriptHost.fetchScriptHost(choice.url, maxBytes, { headers: config.scriptHostHeaders, robloxId: config.scriptHostRobloxId })
          : await fetchRobloxUrl(choice.url, maxBytes);
      }
      const notes = [captureNote || t('get_note', lang, { status: response.status })];
      if(response.obscuraFetch){
        const details=response.obscuraFetch.transport
          ? `Obscura Fetcher captured a VM and authenticated split-page transport (${response.obscuraFetch.transport.page_count} page(s)); payload is not deobfuscated or executed.`
          : 'Obscura Fetcher captured the payload and transport evidence; payload is not deobfuscated or executed.';
        notes.push(details);
      } else if(response.obscuraFetcherFallback){
        notes.push('The extended Obscura Fetcher could not complete; attached response is from the existing guarded request ladder, not a reconstructed source.');
      }
      if (parsed.raw && scriptHost.isScriptHost(host)) {
        // A raw answer can be the host's dumper comment: say so rather than
        // letting a one-line decoy pass as the bootstrap.
        const rawText = response.buffer.toString('utf8', 0, Math.min(response.buffer.length, 4000));
        notes.push(scriptHost.decoyReason(rawText) === 'decoy' ? t('get_raw_decoy', lang) : t('get_raw_note', lang));
      }
      // A protected payload is often a base64 text layer before the VM: saying so
      // saves the reader from wondering whether the fetch worked at all.
      if (looksBase64(response.buffer)) notes.push(t('get_base64', lang));
      if (response.encoded) notes.push(t('get_encoded', lang));
      if (response.profile) {
        const profileKey = response.extracted === 'json' ? 'get_profile_json'
          : response.extracted === 'handshake' ? 'get_profile_handshake' : 'get_profile';
        notes.push(t(profileKey, lang, { profile: response.profile }));
      }
      const note = notes.filter(Boolean).join('\n');
      const getOutputName=response.obscuraFetch?'payload.lua':'response.txt';
      await sendResult(status, { success: response.status >= 200 && response.status < 300, engine: 'Roblox HTTP', originalFilename: 'URL', outputFilename: getOutputName, durationMs: Date.now() - lastStarted.get(message.author.id), note }, lang, { path: response.buffer, name: getOutputName });
      return;
    }

    // A selection consumes the exact bytes that were detected, not a second
    // fetch of a potentially changed URL or attachment.
    stage = 'download';
    const input = message[SELECTION_INPUT]?.input || await obtainInput(choice, config.maxInputBytes, {
      allowBytecode: ['.luac', '.lbc'].includes(parsed.command),
      allowLuauBytecode: parsed.command === '.lbc',
      obscura: parsed.command === '.obs' || parsed.command === '.obsc',
      loaderPlace: parsed.command === '.loader' ? message[SELECTION_INPUT]?.loaderPlace?.placeId : undefined,
      scriptHostHeaders: config.scriptHostHeaders, scriptHostRobloxId: config.scriptHostRobloxId,
    });
    inputSize = input.buffer.length;
    if (!input.buffer.length || (!['.luac', '.lbc'].includes(parsed.command) && input.buffer.includes(0))) {
      throw new Error(t('err_empty_file', lang));
    }
    if (parsed.command === '.lurp') {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer);
      const match = /^\s*--\s*This file was protected using Luraph Obfuscator v(14\.7|14\.8|14\.9|15(?:\.0)?)(?:\s|\[|$)/im.exec(source.slice(0, 8192));
      const detected = match?.[1]?.startsWith('15') ? '15.0' : match?.[1] || null;
      for (const [oldToken, old] of pendingSelections) {
        if (old.userId === message.author.id) { clearTimeout(old.timer); pendingSelections.delete(oldToken); }
      }
      const token = randomBytes(12).toString('hex');
      const timer = setTimeout(() => pendingSelections.delete(token), 10 * 60 * 1000);
      timer.unref?.();
      const versions = ['14.7', '14.8', '14.9', '15.0'];
      const rows = [new ActionRowBuilder().addComponents(...versions.map(version => {
        const enabled = isLuraphVersionSelectable(detected, version);
        const button = new ButtonBuilder().setCustomId(`lurp-version:${token}:${version.replace('.', '-')}`)
          .setLabel(`Luraph v${version}${detected === version ? ' · موصى به' : ''}`)
          .setStyle(detected === version ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(!enabled);
        return button;
      }))];
      const panel = card({title:'Luraph · version analysis', tone:'scan',
        facts:[cardFact('Detected version', detected ? `Luraph v${detected}` : 'Unknown / unsupported'),
          cardFact('Recommendation', detected ? `Luraph v${detected} · موصى به` : 'No version could be reliably detected')],
        blocks:[cardBlock('Version options', 'v14.7 uses the isolated larpcorrupt engine and remains experimental. v14.8 now uses an isolated experimental engine; output is always marked partial and is not verified. v14.9 is not implemented. v15.0 is experimental; output may contain errors and is not verified.')], rows});
      const payload = withComponentsV2Flag({components:[panel.toJSON()], allowedMentions:{parse:[]}});
      const pendingBytes = [...pendingSelections.values()].reduce((sum, entry) => sum + (entry.input?.buffer?.length || 0), 0);
      if (pendingSelections.size >= MAX_PENDING_SELECTIONS || pendingBytes + input.buffer.length > MAX_PENDING_BYTES) {
        clearTimeout(timer);
        await safeEdit(status, textMessage('Too many pending selections. Try again after an earlier panel expires.'));
        return;
      }
      pendingSelections.set(token,{kind:'lurp-version', userId:message.author.id, message, choice, input, lang, timer,
        statusId:status.id, ready:true, expiresAt:Date.now()+10*60*1000, detectedVersion:detected});
      await safeEdit(status,payload);
      return;
    }
    // The sandbox is what makes an ordinary input safe to analyse; a hostile one
    // is a different thing. It is recorded and alerted on, and then the job is
    // stopped before an engine can produce the answer it was probing for.
    // Only what the user submitted is screened as hostile. A document this bot
    // fetched itself — an Obscura bootstrap answering its own entry — calls
    // `game:HttpGet` because that is what it is, and alerting on it would be
    // reporting the bot's own request back to the user as an attack.
    auditLog.record('command', {
      userId: message.author?.id, userTag: message.author?.username,
      guildId: message.guildId, channelId: message.channelId,
      command: parsed.command || null, tool: toolKey,
      fileName: input.name, bytes: input.buffer?.length ?? null,
    });
    const screened = input.obtained === 'bootstrap' ? null : await screenSubmittedSource(message, input, {
      reply: (text) => safeReply(message, textMessage(text)),
    }).catch(() => null);
    if (blocksJob(screened?.scan)) {
      throw Object.assign(new Error('hostile input'), { code: 'HOSTILE_INPUT', scan: screened.scan });
    }

    if (parsed.command === '.loader') {
      const {discoverLoader, fetchSelected} = require('./loader-workflow');
      const {createLoaderRuntime, resolvePlaceNames} = require('./loader-runtime');
      let source;
      try { source = new TextDecoder('utf-8', {fatal:true}).decode(input.buffer); }
      catch { throw Object.assign(new Error('invalid UTF-8'), {code:'INVALID_UTF8'}); }
      tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'loader-bot-'));
      await fs.promises.chmod(tempDir, 0o700);
      const runtime = createLoaderRuntime({dir:tempDir, timeoutMs:Math.min(config.processTimeoutMs, 30000),
        maxOutputBytes:config.maxOutputBytes, allowLogger:!config.disableEnvLogger});
      const selectedPlace = message[SELECTION_INPUT]?.loaderPlace;
      if (selectedPlace) {
        const selected = await fetchSelected(selectedPlace, {...runtime, fetch:async () => ({buffer:input.buffer})});
        if (selected.buffer.length > config.maxOutputBytes) throw Object.assign(new Error('Selected output exceeds the size limit.'), {code:'OUTPUT_LIMIT'});
        require('./sensitive-output').rejectSensitiveOutput(selected.buffer.toString('utf8'));
        const filename = `place-${selectedPlace.placeId}.${selected.mode === 'candidate' ? 'deobfuscated.' : ''}lua`;
        const note = selected.mode === 'candidate'
          ? `Experimental ${selected.engine} candidate; correctness and behavior are unverified. Do not execute untrusted output.`
          : 'Fetched content returned unchanged. Protection may be unsupported or deobfuscation may have failed; no bypass is claimed.';
        progress.stop();
        await sendResult(status, {success:true, engine:'Loader Cracker', originalFilename:'Selected place',
          outputFilename:filename, durationMs:Date.now()-lastStarted.get(message.author.id), note}, lang,
          {path:selected.buffer, name:filename});
        return;
      }
      const discovery = await discoverLoader(source, runtime);
      if (!discovery.places.length) {
        progress.stop();
        await sendError(status, 'No supported PlaceId-to-URL mapping was found. Deobfuscation and the environment logger can be incomplete or unavailable; no map was guessed.', lang, 'engine');
        return;
      }
      const places = await resolvePlaceNames(discovery.places);
      for (const [oldToken, old] of pendingSelections) {
        if (old.userId === message.author.id) {clearTimeout(old.timer); pendingSelections.delete(oldToken);}
      }
      const pendingBytes = [...pendingSelections.values()].reduce((sum, entry) => sum + entry.input.buffer.length, 0);
      if (pendingSelections.size >= MAX_PENDING_SELECTIONS || pendingBytes + input.buffer.length > MAX_PENDING_BYTES)
        throw Object.assign(new Error('Selection queue is full.'), {code:'SELECTION_BUSY'});
      progress.stop();
      const token = randomBytes(12).toString('hex');
      const timer = setTimeout(() => pendingSelections.delete(token), 10 * 60 * 1000); timer.unref?.();
      pendingSelections.set(token, {kind:'loader', ready:false, userId:message.author.id, message, choice, input, lang, timer, places,
        statusId:null, detectionStartedAt:lastStarted.get(message.author.id), expiresAt:Date.now()+10*60*1000});
      try {
        const payload = withComponentsV2Flag({components:buildLoaderPicker(token, places, discovery.stage).map(c => c.toJSON()), allowedMentions:{parse:[]}});
        let displayed;
        if (status?.id && status.editable !== false && typeof status.edit === 'function') {
          try { displayed = await status.edit(payload) || status; } catch { /* try a fresh message */ }
        }
        if (!displayed?.id && status?.channel?.send) displayed = await status.channel.send(payload);
        const pending = pendingSelections.get(token);
        if (!displayed?.id || !pending) throw new Error('Selection message unavailable');
        pending.statusId = displayed.id; pending.ready = true;
        if (displayed.id !== status?.id && typeof status?.delete === 'function') void status.delete().catch(() => {});
      } catch (error) {
        clearTimeout(timer); pendingSelections.delete(token);
        throw Object.assign(new Error('Selection delivery failed.'), {code:'SELECTION_DELIVERY_FAILED', cause:error});
      }
      return;
    }

    // Explicit --executor and --legacy are non-interactive compatibility paths.
    // A selection keeps exactly the fetched bytes and is tied to its author and message.
    if (parsed.command === '.dump' && parsed.executor === undefined && parsed.runtime !== 'legacy' && !message[SELECTION_INPUT]) {
      require('./safe-mode').assertToolAllowed('dump');
      for (const [oldToken, old] of pendingSelections) {
        if (old.userId === message.author.id) { clearTimeout(old.timer); pendingSelections.delete(oldToken); }
      }
      const pendingBytes = [...pendingSelections.values()].reduce((sum, entry) => sum + entry.input.buffer.length, 0);
      if (pendingSelections.size >= MAX_PENDING_SELECTIONS || pendingBytes + input.buffer.length > MAX_PENDING_BYTES)
        throw Object.assign(new Error('Selection queue is full.'), {code:'SELECTION_BUSY'});
      // Stop progress before publishing the picker, so no later progress edit
      // can replace the buttons. Bind only to the message actually delivered.
      progress.stop();
      const token = randomBytes(12).toString('hex');
      const timer = setTimeout(() => pendingSelections.delete(token), 10 * 60 * 1000); timer.unref?.();
      pendingSelections.set(token, {kind:'dump-identity', ready:false, userId:message.author.id, message, choice, input, lang, timer,
        dumpOptions:parsed, statusId:null, detectionStartedAt:lastStarted.get(message.author.id), expiresAt:Date.now()+10*60*1000});
      try {
        const payload = withComponentsV2Flag({components:buildDumpIdentityContainer(token).map(c => c.toJSON()), allowedMentions:{parse:[]}});
        let displayed;
        let editSucceeded = false;
        if (status?.id && status.editable !== false && typeof status.edit === 'function') {
          try { displayed = await status.edit(payload); editSucceeded = true; }
          catch (error) {
            const code = /^[A-Za-z0-9_.-]{1,40}$/.test(String(error?.code || '')) ? error.code : 'unknown';
            console.warn(`Dump selection edit failed: code=${code}; trying a new message`);
          }
          // Discord.js returns the edited message; retain the known original ID
          // if an adapter returns no value after a successful edit.
          if (!displayed?.id && editSucceeded) displayed = status;
        }
        // An edit error must not silently leave a processing card in place.
        // Send a fresh interactive message when the original cannot be edited.
        if (!displayed?.id) displayed = null;
        if (!displayed && status?.channel?.send) {
          displayed = await status.channel.send(payload);
        }
        const pending = pendingSelections.get(token);
        if (!displayed?.id || !pending) throw new Error('Selection message unavailable');
        pending.statusId = displayed.id;
        pending.ready = true;
        if (displayed.id !== status?.id && typeof status?.delete === 'function') {
          void Promise.resolve().then(() => status.delete()).catch(() => {});
        }
      } catch (error) {
        clearTimeout(timer); pendingSelections.delete(token);
        throw Object.assign(new Error('Selection delivery failed.'), {code:'SELECTION_DELIVERY_FAILED', cause:error});
      }
      return;
    }

    if (parsed.command === '.detect') {
      let source;
      try { source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer); }
      catch { throw Object.assign(new Error('invalid UTF-8'), { code: 'INVALID_UTF8' }); }
      const report = await detectStatic(source, { timeoutMs: Math.min(config.processTimeoutMs, 15000) });
      // Detection is advisory. Offer the automatic action only for exactly
      // one supported family; never guess for unknown/conflicting evidence.
      const candidate = report.status === 'identified' && report.candidates?.length === 1 ? report.candidates[0] : null;
      const recommendedTool = engineForFamily(candidate?.family);
      let token = null;
      let reason = recommendedTool ? null : 'detect_action_unavailable';
      if (recommendedTool) {
        for (const [oldToken, old] of pendingSelections) {
          if (old.userId === message.author.id) { clearTimeout(old.timer); pendingSelections.delete(oldToken); }
        }
        const pendingBytes = [...pendingSelections.values()].reduce((sum, entry) => sum + entry.input.buffer.length, 0);
        if (pendingSelections.size >= MAX_PENDING_SELECTIONS || pendingBytes + input.buffer.length > MAX_PENDING_BYTES) {
          reason = 'detect_select_busy';
        } else {
          token = randomBytes(12).toString('hex');
          const timer = setTimeout(() => pendingSelections.delete(token), 10 * 60 * 1000);
          timer.unref?.();
          pendingSelections.set(token, { kind: 'detect', ready: false, userId: message.author.id, message, choice, input, lang, timer,
            recommendedTool, detection: report, statusId: status.id, detectionStartedAt: lastStarted.get(message.author.id),
            expiresAt: Date.now() + 10 * 60 * 1000 });
        }
      }
      try {
        const payload = withComponentsV2Flag({ components: buildDetectionContainer(report, lang, t, { token, reason }).map(c => c.toJSON()),
          allowedMentions: { parse: [] } });
        let displayed;
        let replaced = false;
        try { displayed = await status.edit(payload); }
        catch {
          replaced = true;
          if (!status.channel?.send) throw new Error('no channel');
          displayed = await status.channel.send(payload);
          if (typeof status.delete === 'function') await status.delete().catch(() => {});
        }
        if (token) {
          const pending = pendingSelections.get(token);
          const displayId = displayed?.id || (!replaced && status.id);
          if (!displayId || !pending) throw new Error('selection message unavailable');
          pending.statusId = displayId;
          pending.ready = true;
        }
      } catch {
        if (token) {
          const pending = pendingSelections.get(token);
          if (pending) clearTimeout(pending.timer);
          pendingSelections.delete(token);
        }
        // Preserve the detection report even when interactive delivery fails.
        const disabled = buildDetectionContainer(report, lang, t, { token: null, reason: 'detect_action_delivery_failed' });
        await safeEdit(status, { components: disabled.map(c => c.toJSON()), allowedMentions: { parse: [] } });
      }
      return;
    }

    // A report is not a payload, even if quoted disassembly contains a wrapper.
    if (['.hec', '.deobf'].includes(parsed.command)) {
      const head = input.buffer.subarray(0, 256).toString('utf8').replace(/^[\uFEFF\r\n\t ]+/, '');
      if (head.startsWith('STATIC ANALYSIS ONLY — NOT A DECOMPILED PROGRAM') ||
          head.startsWith('-- STATIC PARTIAL ANALYSIS ONLY — not a reconstructed executable program') ||
          head.startsWith('HERCULES CONSTANTS ONLY — NOT A DECOMPILED PROGRAM') ||
          head.startsWith('-- HERCULES ISOLATED CANDIDATES — NOT THE RECOVERED PROGRAM') ||
          head.startsWith('-- PARTIAL, UNVERIFIED CODE CANDIDATE; NOT THE ORIGINAL PROGRAM.')) {
        throw Object.assign(new Error('Hercules static report input'), { code: 'HERCULES_ANALYSIS_REPORT' });
      }
    }

    // Always offer a choice; only a single supported detection enables the
    // suggested-engine button. Unknown or conflicting evidence is never guessed.
    if (parsed.command === '.deobf') {
      let source;
      try { source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer); }
      catch { throw Object.assign(new Error('invalid UTF-8'), { code: 'INVALID_UTF8' }); }
      const detected = await detectStatic(source, { timeoutMs: Math.min(config.processTimeoutMs, 15000) });
      const candidate = detected.status === 'identified' && detected.candidates?.length === 1 ? detected.candidates[0] : null;
      const recommendedTool = engineForFamily(candidate?.family);
      for (const [oldToken, old] of pendingSelections) {
        if (old.userId === message.author.id) { clearTimeout(old.timer); pendingSelections.delete(oldToken); }
      }
      const pendingBytes = [...pendingSelections.values()].reduce((sum, entry) => sum + entry.input.buffer.length, 0);
      if (pendingSelections.size >= MAX_PENDING_SELECTIONS || pendingBytes + input.buffer.length > MAX_PENDING_BYTES) {
        throw Object.assign(new Error('Selection queue is full.'), { code: 'SELECTION_BUSY' });
      }
      const token = randomBytes(12).toString('hex');
      const containers = buildObfuscatorSelectionContainer(detected, lang, t, token, recommendedTool);
      const timer = setTimeout(() => pendingSelections.delete(token), 10 * 60 * 1000);
      timer.unref?.();
      pendingSelections.set(token, { userId: message.author.id, message, choice, input, lang, timer, recommendedTool, detection: detected,
        exfFlags: parsed.exfFlags, statusId: status.id, detectionStartedAt: lastStarted.get(message.author.id), expiresAt: Date.now() + 10 * 60 * 1000 });
      try {
        // If editing fails, create a new V2 button message and bind its ID.
        const payload = withComponentsV2Flag({ components: containers.map(c => c.toJSON()), allowedMentions: { parse: [] } });
        try { await status.edit(payload); }
        catch {
          if (!status.channel?.send) throw new Error('no channel');
          const replacement = await status.channel.send(payload);
          if (!replacement?.id) throw new Error('no message id');
          pendingSelections.get(token).statusId = replacement.id;
          if (typeof status.delete === 'function') await status.delete().catch(() => {});
        }
      } catch (error) {
        clearTimeout(timer);
        pendingSelections.delete(token);
        // A rejection the payload caused is not a permissions problem, and
        // telling the user to check permissions sent them after the wrong fix.
        const reason = error?.code === 'COMPONENTS_TOO_LARGE' ? 'payload' : 'delivery';
        console.warn(`Selection delivery failed: reason=${reason} code=${/^[A-Za-z0-9_.-]{1,40}$/.test(String(error?.code || '')) ? error.code : 'unknown'}`);
        throw Object.assign(new Error('selection delivery failed'), { code: 'SELECTION_DELIVERY_FAILED', reason });
      }
      return;
    }

    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'deobfs-bot-'));
    await fs.promises.chmod(tempDir, 0o700);
    const inputPath = path.join(tempDir, `input${path.extname(input.name).toLowerCase()}`);
    const outputTool = parsed.command === '.deobf'
      ? Object.values(TOOLS).find(tool => tool.key === toolKey) || TOOLS[parsed.command]
      : TOOLS[parsed.command];
    const outputExtension = parsed.trace ? '.json' : outputExtensionFor(outputTool || { outputExtension: '.lua' }, input.name);
    const familySuffix = toolKey === 'goofyenv' ? '.goofy.environment' : parsed.command === '.snv' ? ((parsed.snvBehavior === true || parsed.trace === true) ? '.snowveil.trace' : '.snowveil.dump') : toolKey === 'obscura' ? '.obscura.report' : toolKey === 'psu' ? '.psu.readable-candidate' : ['luast', 'hercules', 'goofy'].includes(toolKey) ? `.${toolKey}.deobfuscated` : '.deobfuscated';
    const outputName = safeOutputName(input.name, outputExtension, familySuffix);
    const outputPath = path.join(tempDir, outputName);
    await fs.promises.writeFile(inputPath, input.buffer, { mode: 0o600 });

    const startedAt = Date.now();
    engineStartedAt = startedAt;
    if (parsed.exfFlags && toolKey !== 'exfuscator') {
      throw Object.assign(new Error('ExFuscator cleanup options require the ExFuscator engine.'), {code:'EXF_FAILED'});
    }
    let toolResult;
    stage = 'engine';
    // The engine is entered here; the tools that have their own phases ignore this name.
    void progress.stage('Running the engine');
    toolResult = await (toolKey === 'decomplier' ? (key, inPath, outPath, options) => runDecomplier(inPath, outPath, options) : runTool)(toolKey, inputPath, outputPath, {
      exfFlags: parsed.exfFlags,
      exfEnv: toolKey === 'exfuscator' && parsed.exfEnv === true,
      eatSeed: parsed.eatSeed,
      eatLayout: parsed.eatLayout,
      eatProfile: parsed.eatProfile,
      eatSeedScan: parsed.eatSeedScan,
      luaDelivery: toolKey === 'eat',
      tmpDir: tempDir,
      timeoutMs: parsed.command === '.dump' ? Math.min(config.processTimeoutMs, config.dumpTimeoutMs)
        : toolKey === 'flc' ? Math.min(config.processTimeoutMs, parsed.flcDeep === true ? 45000 : 25000)
        : config.processTimeoutMs,
      sourceFilename: input.name,
      // One Lua file per request: optionally ask for the unmodified reconstruction.
      skipGoofyDecompiler: toolKey === 'goofy' && parsed.rawGoofy === true,
      skipGoofyCleaner: toolKey === 'goofy' && parsed.rawGoofy === true,
      rawGoofyEnv: toolKey === 'goofyenv' && parsed.rawGoofyEnv === true,
      runtime: toolKey === 'dump' ? parsed.runtime : undefined,
      snowveilDump: parsed.command === '.snv' && parsed.trace !== true && parsed.snvBehavior !== true,
      snowveilClean: parsed.command === '.snv' && parsed.trace !== true && parsed.snvBehavior === true,
      wynClean: parsed.command === '.wyn' ? parsed.wynReport !== true : undefined,
      luraphStatic: parsed.command === '.lph' && parsed.luraphStatic === true,
      luraphVersion: message[SELECTION_INPUT]?.luraphVersion,
      budgetSteps: parsed.command === '.flc' && parsed.flcDeep === true ? 1000000 : undefined,
      allStates: parsed.command === '.flc' && parsed.flcAll === true ? true : undefined,
      // `.hook --plain`: the readable logger block, for reading and for auditing.
      plain: toolKey === 'hook' && parsed.hookPlain === true,
      staticTamperFallback: parsed.command === '.dump' && parsed.trace !== true,
      exploreEvents: ['dump', 'exfenv'].includes(toolKey) && parsed.exploreEvents === true,
      compat: (toolKey === 'exfenv' && parsed.exfEnvCompat === true) || (toolKey === 'dump' && parsed.dumpCompat === true),
      // `.dump --executor Delta`: the simulated environment answers identifyexecutor()
      // with that name, for a wrapper that stops before decoding without it.
      executor: ['dump', 'snv'].includes(toolKey) ? parsed.executor : undefined,
      trace: toolKey === 'dump' && parsed.trace === true,
      profile: toolKey === 'dump' ? parsed.profile : undefined,
      scheduler: toolKey === 'dump' ? parsed.scheduler : undefined,
      maxOutputBytes: config.maxOutputBytes,
      geminiApiKey: config.geminiApiKey,
      geminiModel: config.geminiModel,
      geminiEndpoint: config.geminiEndpoint,
      onGeminiWarning: (warning) => console.warn(`[${toolKey}] ${warning}`),
      // Called by the pipeline itself where a phase really starts (dumper, hook, cleaner).
      onStage: (name) => { void progress.stage(name); },
    });
    // Cleaning and verification happen inside the tool, before it returns; the two steps
    // are marked at the handover, which is the first moment this side can truthfully say
    // they are behind us.
    void progress.stage('Cleaning dumped output');
    void progress.stage('Verifying reconstructed source');
    void progress.stage('Verifying the result');
    const exfPartial = toolKey === 'exfuscator' && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'exfuscator-candidate';
    if (toolKey === 'exfuscator' && !exfPartial) throw Object.assign(new Error('Invalid ExFuscator result.'), {code:'EXF_FAILED'});
    const exfFallback = exfPartial && toolResult?.exfSourceCandidate?.status === 'unavailable'
      ? toolResult.exfSourceCandidate.fallback : undefined;
    const validExfFallback = exfFallback?.stage === 'RECONSTRUCTION'
      && Number.isSafeInteger(exfFallback.prototype) && exfFallback.prototype >= 0
      && Number.isSafeInteger(exfFallback.instruction) && exfFallback.instruction > 0
      && typeof toolResult.outputPath === 'string';
    const validExfPartialInput = exfPartial && toolResult?.exfInputKind === 'partial'
      && typeof toolResult.outputPath === 'string';
    if (toolKey === 'exfuscator' && !validExfFallback && !validExfPartialInput &&
        (toolResult?.exfSourceCandidate?.status !== 'partial_model_reconstructed' ||
         !toolResult.exfSourceCandidate.outputPath)) {
      throw Object.assign(new Error('Source reconstruction unavailable.'), {code:'EXF_RECONSTRUCTION_UNAVAILABLE'});
    }
    const goofyFinalPartial = toolKey === 'goofy' && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'goofy-final-candidate';
    const decomplierGoofyPartial = toolKey === 'decomplier' && toolResult?.family === 'Goofy' && toolResult?.mode === 'partial-candidate';
    if (toolKey === 'goofy' && (toolResult?.inspectionOnly === true || (toolResult?.partialAnalysis === true && !goofyFinalPartial))) {
      throw Object.assign(new Error('Goofy did not produce a supported result.'), {code: 'GOOFY_FAILED'});
    }
    const durationMs = Date.now() - startedAt;
    const luastStaticData = toolKey === 'luast' && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'constants';
    const lobAnalysis = toolKey === 'luaobfuscator' && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'luaobfuscator-analysis';
    // A MoonVeil 2.x build whose opcodes are not all named: the machine travels
    // as its own artifact, named `machine`, with the refusal attached — never as
    // a `.lua` standing in for source.
    const moonveilMachine = (toolKey === 'mnv' || toolKey === 'mnv2') && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'moonveil-machine';
    const aztCandidate = toolKey === 'azt' && toolResult?.partialAnalysis === true && toolResult?.inspectionOnly === true && toolResult?.partialKind === 'azt-candidate';
    const flcRecovery = toolKey === 'flc' && toolResult?.partialAnalysis === true && toolResult?.inspectionOnly === true && toolResult?.partialKind === 'polsec-recovery';
    if (toolKey === 'flc' && !flcRecovery) throw Object.assign(new Error('Invalid Polsec result'), {code:'POLSEC_FAILED'});
    if (toolKey === 'azt' && !aztCandidate) throw Object.assign(new Error('Invalid AZT result'), {code:'AZT_FAILED'});
    const phsPayload = toolKey === 'phs1xo' && toolResult?.partialAnalysis === true && toolResult?.inspectionOnly === true && toolResult?.partialKind === 'phs1xo-payload';
    if (toolKey === 'phs1xo' && !phsPayload) throw Object.assign(new Error('Invalid PHS1XO result'), {code:'PHS1XO_FAILED'});
    const goofyEnvObservation = toolKey === 'goofyenv' && toolResult?.logger === 'goofy-env';
    if (toolKey === 'goofyenv' && !goofyEnvObservation) throw Object.assign(new Error('Invalid environment observation.'), {code:'GOOFY_ENV_FAILED'});
    const nameLoggerObservation = toolKey === 'namelogger' && toolResult?.logger === 'runtime-names'
      && toolResult?.partialAnalysis === true && toolResult?.partialKind === 'name-logger-observation';
    if (toolKey === 'namelogger' && !nameLoggerObservation) throw Object.assign(new Error('Invalid Names Logger observation.'), {code:'NAME_LOGGER_FAILED'});
    const partialAnalysis = goofyEnvObservation || nameLoggerObservation || flcRecovery || aztCandidate || phsPayload || (toolKey === 'hercules' && toolResult?.partialAnalysis === true) || luastStaticData || goofyFinalPartial || decomplierGoofyPartial || exfPartial || lobAnalysis || moonveilMachine;
    const goofyCandidate = toolKey === 'goofy' && !parsed.rawGoofy && toolResult?.goofyReadableCandidate?.outputPath;
    const exfSource = exfPartial && toolResult?.exfSourceCandidate?.status === 'partial_model_reconstructed'
      ? toolResult?.exfSourceCandidate?.outputPath : undefined;
    let resultPath = exfSource || goofyCandidate || (partialAnalysis && !decomplierGoofyPartial ? (toolResult.outputPath || `${outputPath}.partial.txt`) : outputPath);
    let resultName = goofyEnvObservation
      ? safeOutputName(input.name, '.luau', '.goofy.environment')
      : nameLoggerObservation
      ? safeOutputName(input.name, '.json', '.runtime.names')
      : exfSource
      ? safeOutputName(input.name, '.lua', '.exfuscator.source')
      : exfPartial
      ? safeOutputName(input.name, '.lua', '.exfuscator.partial')
      : goofyFinalPartial || decomplierGoofyPartial
      ? safeOutputName(input.name, '.lua', '.goofy.partial-candidate')
      : goofyCandidate
      ? safeOutputName(input.name, '.lua', '.goofy.readable-candidate')
      : toolKey === 'decomplier' && String(toolResult?.family || '').toLowerCase() === 'goofy' && ['candidate', 'formatted'].includes(toolResult?.mode)
      ? safeOutputName(input.name, toolResult?.syntax === 'luau' ? '.luau' : '.lua', toolResult.mode === 'candidate' ? '.goofy.readable-candidate' : '.goofy.deobfuscated')
      : toolKey === 'decomplier' && ['candidate', 'candidate-fallback', 'formatted', 'constants'].includes(toolResult?.mode)
      ? safeOutputName(input.name, '.txt', ['candidate', 'candidate-fallback'].includes(toolResult.mode) ? '.candidate' : toolResult.mode === 'constants' ? '.constants' : '.formatted')
      : toolKey === 'decomplier' && ['luast', 'hercules', 'goofy'].includes(String(toolResult?.family || '').toLowerCase())
      ? safeOutputName(input.name, toolResult?.syntax === 'luau' ? '.luau' : outputExtension, `.${toolResult.family.toLowerCase()}.deobfuscated`)
      : toolKey === 'decomplier' && toolResult?.syntax === 'luau'
      ? safeOutputName(input.name, '.luau')
      : moonveilMachine
      ? safeOutputName(input.name, '.txt', '.machine.lua')
      : flcRecovery
      ? safeOutputName(input.name, '.lua', '.flc.path')
      : aztCandidate
      ? safeOutputName(input.name, '.txt', '.azt.candidate')
      : phsPayload
      ? safeOutputName(input.name, toolResult?.binary === true ? '.bin' : '.lua', '.phs1xo.extracted')
      : luastStaticData
      ? safeOutputName(input.name, '.luau', '.constants')
      : lobAnalysis
      ? safeOutputName(input.name, '.txt', '.luaobfuscator.analysis')
      : partialAnalysis
        ? safeOutputName(input.name, '.txt', toolResult?.partialKind === 'candidate' ? '.candidate' : '.constants')
        : outputName;

    if (toolKey === 'eat') {
      // Analysis is a runnable constants module; pseudocode is neither source nor
      // a program, so it travels as text instead of pretending to be a chunk.
      const eatMode = toolResult.eatMode || 'analysis';
      resultName = eatMode === 'analysis'
        ? safeOutputName(input.name, '.lua', '.eat.constants')
        : eatMode === 'pseudo'
          ? safeOutputName(input.name, '.txt', '.eat.pseudo')
          : safeOutputName(input.name, '.lua', `.eat.${eatMode}`);
    }
    if (toolKey === 'luraph' && toolResult.luraphMode === 'static_inspection')
      resultName = safeOutputName(input.name, '.txt', '.luraph.static');
    else if (toolKey === 'luraph')
      resultName = safeOutputName(input.name, toolResult.luraphMode !== 'unchanged' || /\.luau$/i.test(input.name) ? '.luau' : '.lua', `.luraph.${toolResult.luraphMode}`);
    if (toolKey === 'xhider') resultName = safeOutputName(input.name,
      ['candidate','embedded_candidate'].includes(toolResult.xhiderMode) ? '.lua' : '.txt', `.xhider.${toolResult.xhiderMode}`);
    // A vendored tool's file keeps the tool's name in it. A candidate is Lua the
    // other project wrote; an analysis bundle is comments and travels as text.
    if ((toolKey === 'mnv' || toolKey === 'mnv2') && toolResult?.externalAnalysis?.delivered) {
      const ext = toolResult.externalAnalysis;
      resultPath = ext.delivered.path;
      // Named like every other delivered file: `<name>.deobfuscated.lua`. The
      // tool that produced it is no more part of the user's filename than it is
      // part of the file.
      resultName = ext.candidate
        ? safeOutputName(input.name, '.lua')
        : safeOutputName(input.name, '.txt', '.analysis');
    }

    // Lua goto is not Luau; return it under a Lua extension regardless of
    // the submitted filename.
    if (['rename', 'format'].includes(toolKey) && toolResult?.syntax === 'lua52') {
      resultName = safeOutputName(input.name, '.lua', familySuffix);
    }

    // Only a real Lua chunk is eligible. Never compile textual results to
    // "clean" them. On any failure retain the exact original binary.
    let autoLuac = null;
    if (toolKey !== 'luac' && toolKey !== 'ironbrew2' && toolKey !== 'mnv' && toolKey !== 'eat' && toolKey !== 'luraph' && !phsPayload && !aztCandidate) {
      const { isLuaBytecode, decompileBytecode } = require('./luac');
      const handle = await fs.promises.open(resultPath, 'r');
      let signature;
      try { signature = Buffer.alloc(4); const read = await handle.read(signature, 0, 4, 0); signature = signature.subarray(0, read.bytesRead); }
      finally { await handle.close(); }
      if (isLuaBytecode(signature)) {
        const candidate = path.join(tempDir, 'auto-unluac.lua');
        try {
          const remaining = config.processTimeoutMs - (Date.now() - startedAt);
          if (remaining <= 0) throw new Error('no time remaining');
          const decoded = await decompileBytecode(resultPath, candidate, {tmpDir:tempDir, timeoutMs:remaining, maxOutputBytes:config.maxOutputBytes});
          toolResult = {...toolResult, syntax: decoded.syntax};
          resultPath = candidate;
          resultName = safeOutputName(input.name, '.lua', '.unluac');
          autoLuac = 'decompiled';
        } catch {
          resultName = safeOutputName(input.name, '.luac', '.original');
          autoLuac = 'retained';
        }
      }
    }
    const stat = await fs.promises.stat(resultPath);
    const result = {
      success: !partialAnalysis && toolResult?.inspectionOnly !== true,
      partialAnalysis,
      inspectionOnly: toolResult?.inspectionOnly === true,
      partialKind: goofyEnvObservation ? 'goofy-env-observation' : nameLoggerObservation ? 'name-logger-observation' : goofyFinalPartial || decomplierGoofyPartial ? 'goofy-final-candidate' : partialAnalysis ? toolResult.partialKind : undefined,
      analysisStatus: goofyEnvObservation || nameLoggerObservation ? toolResult.observationStatus : partialAnalysis ? toolResult.analysisStatus : undefined,
      engine: toolKey,
      originalFilename: input.name,
      outputFilename: resultName,
      outputFilePath: resultPath,
      outputFileId: resultName,
      durationMs,
      size: stat.size,
      syntax: ['lua51', 'lua52', 'lua53', 'lua54', 'luau'].includes(toolResult?.syntax) ? toolResult.syntax : undefined,
      renameStage: toolResult?.renameStage?.status === 'applied' ? toolResult.renameStage : undefined,
    };

    if (toolResult?.formattingWarning) {
      result.formattingWarning = true;
      result.note = t('status_format_warning', lang);
    }
    if (moonveilMachine) {
      // The note is the refusal: what stopped the source, and what the file that
      // did arrive actually is.
      const read = toolResult?.refused?.read;
      const counted = read
        ? ` — ${read.opcodes} opcodes in ${read.held} instructions across ${read.tables} table(s): ${read.named} named by measurement, ${read.unnamed} without a rule`
        : '';
      const why = Number.isInteger(toolResult?.refused?.opcode)
        ? `opcode ${toolResult.refused.opcode} has no rule yet${counted}`
        : 'the lift refused';
      result.note = t('status_moonveil_machine', lang, { why });
      result.reviewWarning = true;
    }

    // `.dump` output is generated from observed behaviour, so the user is told
    // explicitly what they are looking at instead of being left to assume it is
    // the recovered original.
    if (toolKey === 'f77') {
      result.note = [t('status_77_note', lang),
        toolResult?.formattingWarning ? t('status_77_lua52_note', lang) : null,
        toolResult?.cleanupApplied ? t('status_77_cleaner', lang) : null,
        toolResult?.cleanupFailed ? t('status_77_cleaner_failed', lang) : null,
        toolResult?.sourceRecovery ? t('status_77_cleaner_recovery', lang) : null,
        toolResult?.ambiguousHandler ? t('status_77_ambiguous_handler', lang) : null].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'decomplier') {
      result.engine = toolResult.family;
      const note = { candidate: 'status_decomplier_candidate', 'candidate-fallback': 'status_decomplier_candidate_fallback',
        formatted: 'status_decomplier_formatted', 'formatted-source': 'status_decomplier_formatted_source',
        'formatted-fallback': 'status_decomplier_formatted_fallback',
        decompiled: 'status_decomplier_decompiled', 'decompiled-source': 'status_decomplier_decompiled',
        constants: 'status_decomplier_constants', 'psu-lua52-readable': 'status_psu_lua52_readable', 'source-unprocessed': 'status_decomplier_source_unprocessed', 'input-unprocessed': 'status_decomplier_input_unprocessed' }[toolResult.mode] || 'status_decomplier_note';
      result.note = decomplierGoofyPartial ? t('status_goofy_final_partial_note', lang) : toolResult.family?.toLowerCase() === 'goofy' && toolResult.mode === 'candidate'
        ? t('status_goofy_candidate', lang) : t(note, lang);
      result.reviewWarning = true;
    }
    if (toolKey === 'psu') {
      // Show a compact result, not the internal diagnostics or runtime logs.
      // A valid file is still only an unverified candidate.
      result.formattingWarning = false;
      result.note = t('status_psu_brief', lang);
    }
    if (toolKey === 'azt') result.note = t('status_azt_note', lang);
    if (toolKey === 'flc') {
      result.engine = 'Polsec (Fulcrum)';
      result.note = t(toolResult?.gate ? 'status_flc_gate_note' : 'status_flc_note', lang,
        { status: String(toolResult?.status || 'unknown'), statements: String(toolResult?.statements || 0),
          literals: String(toolResult?.literals || 0) });
      result.reviewWarning = true;
    }
    if (toolKey === 'phs1xo') result.note = t('status_phs_note', lang);
    if (toolKey === 'hercules') result.note = t(partialAnalysis ? (toolResult?.partialKind === 'candidate' ? 'status_hercules_candidate_note' : 'status_hercules_partial_note') : 'status_hercules_note', lang);
    if (toolKey === 'exfuscator') {
      const exfNote = exfSource ? (toolResult.exfSourceCandidate.status === 'unavailable' ? 'status_exf_source_unavailable' : 'status_exf_source_note') : 'status_exf_partial_note';
      result.note = validExfFallback
        ? `RECONSTRUCTION: Reconstruction unavailable at prototype ${exfFallback.prototype}, instruction ${exfFallback.instruction}; partial lift attached for inspection only.${toolResult.exfSourceCandidate.hasPrefix === true ? ' An incomplete conditional prefix is included; omitted operations are not no-ops.' : ''} Never execute it.`
        : validExfPartialInput
        ? 'PARTIAL_INPUT: Handler binding and source reconstruction are unavailable; partial lift attached for inspection only. Never execute it.'
        : [t(exfNote, lang),
          toolResult?.cleanupApplied ? t('status_exf_cleanup_applied', lang) : null,
          toolResult?.cleanupFailed ? t('status_exf_cleanup_failed', lang) : null].filter(Boolean).join('\n\n');
      const hypothesisStop = toolResult?.exfSourceCandidate?.hypothesisStop;
      if (validExfFallback && Number.isSafeInteger(hypothesisStop) && hypothesisStop > 0 && hypothesisStop <= 1000000) {
        result.note += `\n\nA guarded speculative preview assumes one unverified same-register copy and possibly an initially nil register. It stops at instruction ${hypothesisStop}; it is not recovered source or proof of dispatch. Do not execute it.`;
      }
      if (exfSource && toolResult.exfSourceCandidate.wrapperDiscardsResults === true) {
        result.note += '\n\nOuter wrapper syntax discards call results; the candidate models VM entry, not the wrapper result. Binding and behavior remain unverified.';
      }
      const cleaner = toolResult?.outputCleaner;
      if (cleaner?.status === 'completed' && Number.isSafeInteger(cleaner.changes) && cleaner.changes > 0 && cleaner.changes <= 1000000) {
        result.note += '\n\n' + t('status_exf_field_cleaner', lang, {count:cleaner.changes});
      } else if (cleaner?.status === 'skipped') result.note += '\n\n' + t('status_exf_field_cleaner_skipped', lang);
      if (parsed.exfEnv) {
        const evidence = toolResult?.envEvidence;
        result.note += '\n\n' + (evidence?.status === 'completed' && Number.isSafeInteger(evidence.matches) && evidence.matches >= 0 && evidence.matches <= 32
          ? t('status_exf_env_evidence', lang, {count:evidence.matches})
          : t('status_exf_env_unavailable', lang));
        if (evidence?.status === 'completed' && Number.isSafeInteger(evidence.names) && evidence.names >= 0 && evidence.names <= 32) {
          result.note += '\n' + t('status_exf_env_names', lang, {count:evidence.names});
        }
      }
      result.reviewWarning = true;
    }
    if (toolKey === 'luaobfuscator') {
      result.note = lobAnalysis
        ? 'Partial static analysis only: no Lua program was recovered. Opcode matches and string candidates are unverified and can be false positives.'
        : toolResult?.assumedSerializer
        ? 'Experimental VM lift: bytecode serialization and bootstrap are assumed, not verified. Output retains low-level control flow and may be incorrect or omit side effects or errors. Do not execute untrusted output.'
        : 'Unverified LuaObfuscator candidate; simplification may omit decoder side effects or errors and assume standard libraries. Syntax checks do not prove equivalent behavior. Do not execute untrusted output.';
      result.reviewWarning = true;
    }
    if (toolKey === 'namelogger') {
      result.note = t('status_names_observation', lang)
        + `\n\nObserved ${Number.isSafeInteger(toolResult?.runtimeEntries) ? toolResult.runtimeEntries : 0} function entries (${Number.isSafeInteger(toolResult?.nameCount) ? toolResult.nameCount : 0} unique labels), ${Number.isSafeInteger(toolResult?.callCount) ? toolResult.callCount : 0} call shapes, and ${Number.isSafeInteger(toolResult?.dynamicCaptureCount) ? toolResult.dynamicCaptureCount : 0} dynamic source capture(s). Run status: ${['completed','runtime_error','timeout','loop_budget','syntax_error','output_limit'].includes(toolResult?.observationStatus) ? toolResult.observationStatus : 'unknown'}.`;
      result.reviewWarning = true;
    }
    if (toolKey === 'goofyenv') {
      result.note = `Partial simulated environment observations only; not deobfuscated source. Run status: ${['completed','runtime_error','timeout','loop_budget','syntax_error','output_limit'].includes(toolResult?.observationStatus) ? toolResult.observationStatus : 'unknown'}. Check the report for errors and limits.`;
      if (toolResult?.limitation === 'font_metrics') result.note += ' Roblox font metrics were requested but are unavailable; no text size was guessed.';
      if (toolResult?.curveLimited === true) result.note += ' Curve or rotation results used approximate simulated math and may affect protected decoders.';
      result.reviewWarning = true;
    }
    if (toolKey === 'goofy') { result.note = t(goofyFinalPartial ? 'status_goofy_final_partial_note' : goofyCandidate ? 'status_goofy_candidate' : 'status_goofy_note', lang); result.reviewWarning = true; }
    if (toolKey === 'luast') result.note = t(luastStaticData ? 'status_luast_constants_note' : 'status_luast_note', lang);
    if (toolKey === '25ms') {
      const report = toolResult?.prometheus25 || {};
      const syntax = report.syntax?.valid === true ? 'Lua syntax passed validation' : 'Lua syntax did not pass validation';
      result.note = `Raw output from the static Prometheus25 pipeline; ${Number(report.vmFunctionsLifted || 0)} VM function(s) lifted, ${Number(report.missingEntries || 0)} missing entry block(s), and ${syntax}. This is the exact engine output: no Renamer, label repair, or post-processing was applied. Source recovery and behavioral equivalence are not established. Do not execute untrusted output.`;
      result.reviewWarning = true;
    }
    if (toolKey === 'wynfuscate') {
      // Two facts must travel with the file itself, because the output is a Lua
      // comment header: (1) a guard-only sample has no payload to recover, and
      // (2) destructive rename artefacts are reported, not repaired.
      const wynReport = toolResult?.report || {};
      const damage = (wynReport.damageKinds || []).join(', ');
      result.note = toolResult?.guardOnly
        ? 'wYnFuscate Anti-Tamper guard only: the file carries no protected payload, so nothing was decrypted. '
          + 'The report maps the constant table, index table and encoded arrays; the body is appended verbatim.'
        : `Static wYnFuscate analysis (${wynReport.variant || 'unrecognised variant'}); the input was not executed.`
          + (wynReport.payloadDecoded
            ? ` The base85 layer was decoded (${wynReport.payloadDecoded} bytes), but the compression layer beneath it is left encoded, so this is not recovered source.`
            : ' No string layer was found to decode: this variant keeps its payload in the VM, so nothing was recovered.')
          + ` Recovered ${wynReport.plainStrings || 0} plain strings and ${wynReport.apiSurfaces || 0} environment surfaces; ${wynReport.numericTables || 0} numeric table(s) reported as shape only. The encrypted body is not returned.`;
      if (damage) result.note += ` Destructive rename artefacts present (${damage}); they are not recoverable from this file.`;
      result.reviewWarning = Boolean(toolResult?.guardOnly || wynReport.damageFindings);
    }
    if (toolKey === 'clyde') {
      result.note = [toolResult?.formattingWarning ? t('status_format_preserved', lang) : null, clydeReviewNote(toolResult?.clydeReview, lang)].filter(Boolean).join('\n\n');
      result.reviewWarning = !Array.isArray(toolResult?.clydeReview) || toolResult.clydeReview.length > 0;
    }
    if (toolKey === 'wearedevs' || toolKey === 'rbxlol') {
      result.note = [toolResult?.formattingWarning ? t('status_format_warning', lang) : null,
        engineReviewNote(toolKey, toolResult?.engineReview, lang)].filter(Boolean).join('\n\n');
      result.reviewWarning = !Array.isArray(toolResult?.engineReview) || toolResult.engineReview.length > 0;
    }
    // `.obs <entry URL>` read what the host would hand out; say where the bytes
    // came from, because a bootstrap report is not a payload report.
    if (toolKey === 'obscura' && input.obtained === 'bootstrap') {
      result.note = t('status_obscura_bootstrap_source', lang, { code: String(input.refusal?.code || 'refused').toLowerCase() });
      result.reviewWarning = true;
    }
    // A bootstrap report is the end of what the host will say, so the reply says
    // what to do with it instead of leaving the user to infer it from the file.
    if (toolKey === 'obscura' && toolResult?.obscura?.kind === 'bootstrap') {
      const entry = String(toolResult.obscura.download || '').slice(0, 300);
      result.note = [result.note, t('status_obscura_bootstrap_next', lang, {
        entry: entry ? `\`${entry}\`` : t('status_obscura_bootstrap_no_entry', lang),
        project: String(toolResult.obscura.project || '').slice(0, 96),
      })].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'exfenv') {
      result.note = t('status_exfenv_note', lang);
      if (toolResult?.compat === true) result.note += '\n' + t('status_exfenv_compat', lang);
      if (parsed.exploreEvents) {
        const exploration = toolResult?.exploration;
        if (exploration && ['completed', 'attempted', 'errors', 'skipped', 'timeouts'].every(key => Number.isSafeInteger(exploration[key]) && exploration[key] >= 0 && exploration[key] <= 20)) {
          result.note += '\n' + t('status_exfenv_explore', lang, exploration);
        } else result.note += '\n' + t('status_dump_explore', lang);
      }
      if (toolResult?.exploration?.limited) result.note += '\n' + t('status_dump_limits', lang);
      const diagnostic = toolResult?.diagnostic;
      if (diagnostic?.status === 'runtime_error') result.note += '\n' + t('status_dump_runtime_error', lang);
      if (diagnostic && ['outputLimit', 'snapshotLimit', 'callbackLimit', 'schedulerLimit', 'instanceLimit'].some(key => diagnostic[key] === true)) result.note += '\n' + t('status_dump_limits', lang);
      if (diagnostic && (diagnostic.taskYielded === true || diagnostic.taskErrors > 0 || diagnostic.pendingTasks > 0)) result.note += '\n' + t('status_dump_tasks_incomplete', lang);
      result.reviewWarning = true;
    }
    if (toolKey === 'hook') {
      result.engine = 'hook';
      result.note = t('status_hook_note', lang);
      if (toolResult?.hookBuild && Number.isSafeInteger(toolResult.payloadBytes)) {
        result.note += `\n\n${toolResult.payloadBytes} bytes of input, copied byte for byte (sha256 ${String(toolResult.sha256 || '').slice(0, 16)}…).`;
      }
      result.reviewWarning = true;
    }
    if (toolKey === 'dump') {
      result.engine = parsed.command === '.snv' ? 'SnowVeil Dumper' : 'dump';
      if (toolResult?.recoveredFrom === 'static-vm-candidate') {
        result.note = 'The runtime timed out. This attachment is a narrow conditional static VM candidate, not an observed trace or proof that the tamper was bypassed. Do not execute it.';
        result.reviewWarning = true;
      } else if (toolResult?.recoveredFrom === 'runtime-load' && toolResult?.layers && toolResult.layers.readable === false) {
        result.note = t('status_dump_note_chain_blocked', lang, {
          hints: (toolResult.layers.blocked || []).join(', ') || 'encoded layers',
        });
      } else if (toolResult?.recoveredFrom === 'runtime-chain') {
        result.note = t('status_dump_note_chain', lang, {
          count: toolResult.layers?.count ?? 0,
          sizes: (toolResult.layers?.sizes || []).join(' → '),
          reason: String(toolResult.layers?.stopped || '').slice(0, 120),
        });
      } else if (toolResult?.recoveredFrom === 'runtime-load') {
        result.note = t('status_dump_note_runtime', lang);
      } else if (parsed.trace) {
        result.note = t('status_dump_trace', lang);
      } else {
        result.note = t('status_dump_note', lang, { lines: toolResult?.stats?.lines ?? 0 });
      }
      if (parsed.command === '.snv' && toolResult?.snowveilDump) {
        const snowveil = toolResult.snowveilDump;
        result.note = t('status_snv_dump', lang, {
          version: snowveil.version ? `v${snowveil.version}` : 'unlabelled',
          slices: snowveil.slices,
          decoded: snowveil.slicesDecoded,
          bytes: snowveil.decodedBytes,
          captured: snowveil.captureChunks,
        });
        for (const warning of toolResult.snowveilWarnings || []) result.note += '\n' + String(warning).slice(0, 300);
        result.reviewWarning = true;
      } else if (parsed.command === '.snv') result.note += '\n' + t('status_snv_note', lang);
      if (toolResult?.snowveilCleaner === 'completed') result.note += '\n' + t('status_snv_clean', lang);
      if (toolResult?.existingTrace === true) result.note += '\n' + t('status_snv_clean_existing', lang);
      if (parsed.exploreEvents) result.note += '\n' + t('status_dump_explore', lang);
      const diagnostic = toolResult?.stats?.diagnostics;
      if (diagnostic?.compat === true) result.note += '\n' + t('status_dump_compat', lang);
      if (diagnostic?.status === 'runtime_error') result.note += '\n' + t('status_dump_runtime_error', lang);
      if (diagnostic && ['outputLimit', 'snapshotLimit', 'callbackLimit', 'schedulerLimit', 'instanceLimit', 'explorationLimit'].some(key => diagnostic[key] === true)) {
        result.note += '\n' + t('status_dump_limits', lang);
      }
      if (diagnostic && (diagnostic.taskYielded === true || diagnostic.taskErrors > 0 || diagnostic.pendingTasks > 0)) {
        result.note += '\n' + t('status_dump_tasks_incomplete', lang);
      }
      result.reviewWarning = true;
    }
    if (toolResult?.universalScan && toolResult.universalScan.status !== 'scanned') {
      result.note = [result.note, t('status_universal_unavailable', lang)].filter(Boolean).join('\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'luau-bytecode') {
      result.note = 'Experimental static Luau bytecode decompilation; output may be incomplete or incorrect. Syntax validation does not prove equivalence. Do not execute untrusted output.' + (toolResult.hasWarnings ? ' The decompiler reported additional reconstruction limitations.' : '');
      result.reviewWarning = true;
    }
    if (toolKey === 'luac' || autoLuac) {
      result.note = [result.note, autoLuac === 'retained' ? 'Lua bytecode was retained unchanged because unluac could not safely process it.' : 'unluac output is unverified; syntax validation does not prove equivalent behavior. Do not execute untrusted output.'].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    const extraFiles = [];
    if (toolKey !== 'goofy' && toolResult?.luastReadableCandidate) {
      extraFiles.push({ path: toolResult.luastReadableCandidate.outputPath,
        name: safeOutputName(input.name, '.luau', '.luast.partial-candidate') });
      result.note = [result.note, t('status_luast_readable_candidate', lang)].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'exfuscator' && exfPartial && !parsed.exfEnv && toolResult?.exfLift2srcCandidate?.outputPath) {
      extraFiles.push({ path: toolResult.exfLift2srcCandidate.outputPath,
        name: safeOutputName(input.name, '.lua', '.exfuscator.readable') });
      result.note = [result.note, t('status_exf_readable_note', lang)].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'eat' && toolResult?.eatAnalysisPath) {
      extraFiles.push({ path: toolResult.eatAnalysisPath,
        name: safeOutputName(input.name, '.json', '.eat.analysis') });
      result.reviewWarning = true;
    }
    if (toolKey !== 'goofy' && toolKey !== 'decomplier' && toolResult?.stringsCandidate) {
      const candidate = toolResult.stringsCandidate;
      const candidateName = safeOutputName(input.name, '.txt', '.strings-candidate');
      extraFiles.push({ path: candidate.outputPath, name: candidateName });
      result.note = [result.note, t('status_strings_candidate', lang, { count: candidate.decoded, refs: candidate.unexaminedFunctionReferences })].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'hercules' && toolResult?.nameLoggerObservation?.status === 'observed') {
      const observationFile = Array.isArray(toolResult.additionalFiles)
        ? toolResult.additionalFiles.find(file => file?.name?.endsWith('.runtime.names.json')) : null;
      if (observationFile?.path) {
        extraFiles.push({path:observationFile.path,name:safeOutputName(input.name,'.json','.runtime.names')});
        result.reviewWarning = true;
        result.note = [result.note,
          `Name Logger observed ${toolResult.nameLoggerObservation.names} runtime function name(s) and ${toolResult.nameLoggerObservation.calls} call shape(s). See the separate .runtime.names.json observation; it is partial execution evidence, not recovered original identifiers.`]
          .filter(Boolean).join('\n\n');
      }
    }
    if (toolResult?.snowveilDecodedPath) {
      extraFiles.push({ path: toolResult.snowveilDecodedPath,
        name: safeOutputName(input.name, '.txt', '.snowveil.decoded') });
      result.note = [result.note, t('status_snv_decoded', lang, { bytes: toolResult.snowveilDecodedBytes || 0 })].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    if (toolKey === 'goofy' && toolResult?.goofyCleanedCandidate?.outputPath) {
      extraFiles.push({ path: toolResult.goofyCleanedCandidate.outputPath,
        name: safeOutputName(input.name, '.lua', '.goofy-cleaned-candidate') });
      result.note = [result.note, t('status_goofy_cleaner_candidate', lang)].filter(Boolean).join('\n\n');
      result.reviewWarning = true;
    }
    // Reuse .deobf's exact detection. Direct commands get a separate bounded,
    // best-effort static detector; it cannot change or invalidate the result.
    let detection = message[SELECTION_INPUT]?.detection;
    if (!detection && (toolKey === 'ironbrew2' || toolKey === 'mnv' || toolKey === 'eat')) detection = {status:'not-applicable'};
    if (!detection && toolKey === 'luac') detection = {status:'not-applicable'};
    if (!detection && toolKey === 'luau-bytecode') detection = {status:'luau-bytecode'};
    if (!detection) {
      try {
        const source = new TextDecoder('utf-8', {fatal:true}).decode(input.buffer);
        detection = await detectStatic(source, {timeoutMs: Math.min(config.processTimeoutMs, 3000)});
      } catch { detection = {status:'unavailable'}; }
    }
    if (toolKey === 'eat') {
      result.reviewWarning = true;
      const recovered = Number.isSafeInteger(toolResult.eatConstants) && toolResult.eatConstants > 0
        ? ` The attachment is a Lua module you can run: it holds ${toolResult.eatConstants} recovered constant(s), ${toolResult.eatStrings} distinct string(s), across ${toolResult.eatPrototypes} prototype(s), decrypted with the pinned cipher.`
        : ' The attachment is a Lua module built from the report.';
      const details = {
        analysis: `Recovered constants only, not the program: naming this build's VM opcodes needs its generator seed, and an exhaustive search of seeds 0–${(Number.isSafeInteger(toolResult.seedScanLimit) ? toolResult.seedScanLimit : 1048576).toLocaleString('en-US')} found no match.` + recovered + ' Unverified cipher output, not source: supply `--seed=N` (and `--layout=op,a,b,c` if known) for pseudocode or a source candidate. The unchanged JSON report is attached separately.',
        pseudo: 'Automatically cleaned, unverified, non-executable pseudocode, delivered as text; source recovery is unsupported for this input. Unresolved markers remain; control flow, guards, closures and behavior can be incomplete or incorrect.',
        candidate: 'Automatically cleaned, unverified source-like candidate, not the original source; unlifted prototypes and runtime behavior are not verified.',
        reference: 'Official upstream-published source reference for this exact sample, with comments removed (github.com/tienxida112-blip/Eatfuscator, tag 0.50.0, Test/cases_state_machine.lua). This is a hash-based reference lookup, NOT a deobfuscation result; equivalence to the protected artifact has not been independently verified.'
      };
      result.note = (details[toolResult.eatMode] || details.analysis) + (toolResult.officialSampleMetadata ? ' Exact official sample matched by SHA-256; its published seed and a candidate layout were used.' : '') + (toolResult.inferredLayout ? ' Field layout was inferred heuristically from loader syntax and is not verified.' : '') + (toolResult.smallSeedFound ? ' A seed in the bounded range 0–65535 matched embedded key material; this does not verify behavior.' : '') +
        (toolResult.assumedProfile === '0.51.1' ? ' Assumed 0.51.1 profile; this is not version detection or verification.' : toolResult.assumedProfile === 'legacy' ? ' Assumed legacy cipher profile; newer inputs may require an explicit profile.' : '');
    }
    if (toolKey === 'luraph') {
      result.reviewWarning = true;
      result.note = toolResult.luraphMode === 'static_inspection'
        ? 'Static anatomy only: the wrapper was read and counted, not executed. Encoded LPH payloads stay encoded, no opcode semantics were assigned, and no application source was recovered or invented. Do not execute the input.'
        : toolResult.luraphMode === 'behavior_trace'
        ? `Behavior trace from an instrumented simulated run, not deobfuscated source. ${toolResult.luraphSandboxed ? 'The run used the Linux filesystem/network sandbox.' : 'This backend does not provide OS isolation.'} Unobserved branches and behavior are missing; equivalence is not established.${toolResult.luraphRuntimeIssue === 'missing_or_invalid_key' ? ' The input stopped at a missing/invalid-key check; captured behavior is incomplete.' : ''} Do not execute untrusted code.`
        : toolResult.luraphMode === 'vm_analysis_report'
        ? 'Luraph v15.0 VM analysis report only: this is not recovered application source. The run used the restricted Linux filesystem/network sandbox; output is experimental and incomplete.'
        : toolResult.luraphMode === 'vm_analysis'
        ? 'Bounded VM analysis only: this may describe the protection VM, not the application. Unresolved blocks remain; this is not recovered source. Do not execute the output.'
        : toolResult.luraphMode === 'partial_candidate'
        ? `Partial recovery candidate: unlifted blocks or devirtualization errors remain. This is not complete source and may not run correctly. ${toolResult.luraphSandboxed ? 'The run used the Linux filesystem/network sandbox.' : 'The input run was not OS-isolated.'} Behavior is unverified; do not execute untrusted code.`
        : toolResult.luraphMode === 'candidate'
          ? `Experimental recovery candidate from an instrumented capture run. ${toolResult.luraphSandboxed ? 'The run used the Linux filesystem/network sandbox.' : 'This backend does not provide OS isolation.'} Completeness and behavior are unverified. Do not execute untrusted code.`
          : toolResult.luraphMode === 'formatted_wrapper'
            ? 'Formatting only: this is still the protected wrapper, not deobfuscated application source. Syntax was checked, but behavior is not guaranteed. Do not execute untrusted code.'
            : 'Unchanged input: source recovery was unavailable and no safe formatting was produced. The file is still protected, not deobfuscated source. Do not execute untrusted code.';
    }
    if (toolKey === 'xhider') {
      result.reviewWarning = true;
      result.note = toolResult.xhiderMode === 'candidate'
        ? `Experimental XHider candidate; may be incomplete or incorrect and is not verified. Missing/unknown opcode instructions: ${toolResult.xhiderMissing ?? 'not reported'}; unresolved emitter operations: ${toolResult.xhiderUnknown ?? 'not reported'}. Do not execute untrusted output.`
        : toolResult.xhiderMode === 'embedded_candidate'
          ? `Unluac recovered one embedded Lua bytecode chunk, not necessarily the main program. The enclosing XHider VM has ${toolResult.xhiderMissing ?? 'unknown number of'} unresolved instructions. Unverified; do not execute.`
          : toolResult.xhiderMode === 'partial_image'
            ? `Partial static VM image analysis only, not recovered source; ${toolResult.xhiderMissing ?? 'unknown number of'} instructions have unresolved meanings. Image and constants are unverified. Do not execute the output.`
            : `XHider reconstruction did not produce a usable result (${toolResult.xhiderReason || 'unknown'}). The attached file is the unchanged input, not deobfuscated source. Do not execute it.`;
    }
    if ((toolKey === 'mnv' || toolKey === 'mnv2') && toolResult?.moonveilV2) {
      // 2.x is not a VM dump: the pass reads the operands behind the chunk's
      // decoders and leaves the program itself alone. Saying "dumped the VM"
      // here would claim a reconstruction that did not happen.
      result.reviewWarning = true;
      result.engine = `MoonVeil ${toolResult.moonveilV2.version}`;
      const v2 = toolResult.moonveilV2;
      // Which of the three deliveries this is comes from what happened, not
      // from the build; `v2Note` holds that decision so it can be tested.
      const note = require('./moonveil-engine').v2Note(v2);
      result.note = t(note.key, lang, note.params);
      // The command is a hint: say which reader actually ran when they differ.
      if (v2.routed) result.note = `${t('note_mnv_routed_v2', lang)} ${result.note}`;
    } else if ((toolKey === 'mnv' || toolKey === 'mnv2') && toolResult?.externalAnalysis) {
      // A static reading of a MoonVeil build. The reply says which build and how
      // far the file can be trusted — two lines, no tool names, no credits.
      const ext = toolResult.externalAnalysis;
      result.reviewWarning = true;
      result.engine = ext.version && ext.version !== 'unbannered' ? `MoonVeil ${ext.version}` : 'MoonVeil';
      // A verified candidate is a different claim from an unverified one, and the
      // two sentences are not interchangeable.
      const verdict = ext.verification?.status;
      result.note = ext.candidate
        ? verdict === 'same'
          ? t('note_mnv_external_verified', lang, { version: ext.version || 'unbannered' })
          : verdict === 'differs'
            ? t('note_mnv_external_differs', lang, { version: ext.version || 'unbannered' })
            : t(ext.source === 'primary' ? 'note_mnv_external_primary' : 'note_mnv_external_analysis', lang, {
                version: ext.version || 'unbannered',
                what: t(ext.candidate.complete ? 'note_mnv_external_candidate_complete' : 'note_mnv_external_candidate', lang),
              })
        : t('note_mnv_external_no_candidate', lang, { version: ext.version || 'unbannered' });
    } else if ((toolKey === 'mnv' || toolKey === 'mnv2') && toolResult?.runtimeEngine) {
      // The MoonVeil CLI dumps the VM by running the submission under
      // luau. That is a different claim from a static reconstruction, and the
      // reply has to say so rather than reuse the static wording.
      result.reviewWarning = true;
      result.engine = 'MoonVeil';
      result.note = `${toolResult.routed ? `${t('note_mnv_routed_v1', lang)} ` : ''}${t('status_mnv_runtime', lang)}`;
    }
    if (toolResult?.renameStage?.status === 'applied') {
      const names = Number.isSafeInteger(toolResult.renameStage.renamedNames) ? toolResult.renameStage.renamedNames : 0;
      const occurrences = Number.isSafeInteger(toolResult.renameStage.renamedOccurrences) ? toolResult.renameStage.renamedOccurrences : 0;
      result.note = [result.note, t('status_rename_applied', lang, { names, occurrences })].filter(Boolean).join('\n\n');
    }
    const { prepareSourceAttachment } = require('./output-branding');
    // Hercules is a source-only delivery: never attach Name Logger traces,
    // constants, isolated candidates, or any other sidecar beside the Lua file.
    const outgoingItems = toolKey === 'hercules'
      ? [{path: resultPath, name: resultName}, ...extraFiles.filter(file => file.name?.endsWith('.runtime.names.json'))]
      : [{path: resultPath, name: resultName}, ...extraFiles];
    const outgoing = await Promise.all(outgoingItems.map((item, i) =>
      prepareSourceAttachment(item, toolKey, tempDir, i, config.maxOutputBytes)));
    const outputBytes = (await fs.promises.stat(outgoing[0].path)).size;
    const toolLabel = outputTool?.label || toolKey;
    // Read the result in a browser without downloading it. Opt-in through
    // PASTEFY_TOKEN, text-only, and never allowed to change the result: a paste
    // that fails leaves the attachment, the note and the status as they were.
    const paste = await require('./pastefy').attachResultPaste({
      result,
      filePath: outgoing[0].path,
      title: `${toolLabel}: ${input.name}`,
    });
    if (paste.status === 'published') {
      result.note = [result.note, t('status_pastefy_note', lang, { url: paste.url, bytes: paste.bytes })]
        .filter(Boolean).join('\n\n');
    } else if (paste.status !== 'disabled') {
      // The reason is kept for the log, not for the card: a user cannot act on it.
      result.pasteFailed = paste.status;
    }
    // Keep verbose result reports out of the public Embed. The attachment and
    // compact status facts are the user-facing result.
    result.durationMs = Date.now() - startedAt;
    stage = 'deliver';
    void progress.stage('Preparing download');
    progress.stop();
    await sendResult(status, result, lang, {...outgoing[0], additional: outgoing.slice(1)});
  } catch (error) {
    // The host withheld the payload but did hand out the bootstrap that asks for
    // it. Attaching it is the difference between "nothing" and "everything the
    // gate allows", and it is labelled for what it is.
    if (parsed.kind === 'get' && error?.bootstrap && error.code === 'OBSCURA_PAYLOAD_REFUSED') {
      const bootstrapDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'get-bootstrap-')).catch(() => null);
      if (bootstrapDir) {
        const bootstrapPath = path.join(bootstrapDir, 'bootstrap.lua');
        try {
          await fs.promises.writeFile(bootstrapPath, error.bootstrap);
          await sendResult(status, {
            success: false,
            engine: 'Roblox HTTP',
            originalFilename: 'URL',
            outputFilename: 'bootstrap.lua',
            durationMs: Date.now() - (lastStarted.get(message.author.id) || Date.now()),
            note: t('get_bootstrap_note', lang, { detail: describeGetAttempts(error.attempts, error) }),
          }, lang, { path: bootstrapPath, name: 'bootstrap.lua' });
        } finally {
          await fs.promises.rm(bootstrapDir, { recursive: true, force: true }).catch(() => {});
        }
        return;
      }
    }
    const diagnostic = f77FailureLog(error) || ironveilFailureLog(error) || herculesFailureLog(error)
      || exfuscatorFailureLog(error, engineStartedAt === undefined ? null : Date.now() - engineStartedAt, inputSize);
    if (diagnostic) console.warn(diagnostic);
    // Some failures are attempts, not accidents: a hostile upload, a fetch to an
    // internal address, or repeated oversized files. Those feed the guard.
    await recordFailureAbuse(message, error, lang);
    const text = parsed.kind === 'get'
      ? getFailureText(error, lang)
      : toolKey === 'dump' && error.code === 'SYNTAX_INVALID' ? 'The submitted script could not be parsed.' : userError(error, lang);
    // Unknown failures still surface as the generic message; the notice adds a
    // correlation ref that is logged next to a code-only breadcrumb, so the
    // cause is traceable without ever logging submitted content.
    const replyText = !diagnostic && text === t('err_internal_error', lang)
      ? internalFailureNotice(error, lang, stage) : text;
    const errorKind = stage === 'download' ? 'input' : 'engine';
    if (status) await sendError(status, replyText, lang, errorKind);
    else await sendError(message, replyText, lang, errorKind);
  } finally {
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    activeUsers.delete(message.author.id);
    // Even if sending the status failed, a queued ticket must be consumed or
    // released so it cannot strand the single worker.
    if (!hasSlot && ticket.queued) { ticket.cancel(); hasSlot = await ticket.ready; }
    if (hasSlot) jobQueue.release();
  }
}

async function start() {
  console.log(deploymentInfo());
  if (!config.token) throw new Error('Set DISCORD_TOKEN in DiscordBot/.env or hosting environment variables.');
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMembers],
    partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
  });
  const memberWelcome = require('./member-welcome').createMemberWelcome({
    client, guildId: config.guildId, channelId: config.welcomeChannelId, roleId: config.memberRoleId,
  });
  client.once('ready', (readyClient) => {
    console.log(`Deobfuscations bot ready as ${readyClient.user.tag}`);
    // Settings as the process sees them: presence, not values. This is what an
    // operator checks after changing a Railway variable.
    for (const line of require('./env-report').describeEnv()) console.log(`Config: ${line}`);
    // Every card signs itself with the bot's own name, so the footer is the
    // account people are talking to rather than a constant in the source.
    setCardBrand(readyClient.user.username);
    // The pack is already on the server: adopt it before the first reply, so no
    // one has to run `.emojis` to see icons.
    syncEmojiMap(readyClient, { guildId: config.guildId })
      .then(({ added, found }) => console.log(`Emoji map: ${found} visible, ${added} added.`))
      .catch(() => console.error('Emoji sync failed.'));
    watchEmojiChanges(readyClient, { guildId: config.guildId });
    // Message and file logging. Deleted messages are the only record of a file
    // someone removed, so both a channel and the audit file are written; the
    // channel is optional, the file is the durable copy.
    const logChannelId = String(process.env.LOG_CHANNEL_ID || '').trim();
    Promise.resolve(logChannelId && readyClient.channels?.fetch ? readyClient.channels.fetch(logChannelId) : null)
      .then(channel => {
        require('./event-log').attachEventLogging({
          client: readyClient,
          audit: auditLog,
          channel: channel && typeof channel.send === 'function' ? channel : null,
          logCreates: process.env.LOG_MESSAGES === '1',
          logContent: process.env.LOG_MESSAGE_CONTENT !== '0',
        });
        if (!channel) console.log('Message logging: audit file only (set LOG_CHANNEL_ID for a channel).');
      })
      .catch(() => require('./event-log').attachEventLogging({ client: readyClient, audit: auditLog }));
    requestDeploymentAnnouncement(readyClient);
    memberWelcome.start();
  });
  const antiRaid = createAntiRaid({guildId:config.guildId, ownerId:config.ownerId, autoTimeout:config.antiRaidAutoTimeout});
  client.on('messageCreate', (message) => {
    attachmentMonitor.create(message);
    antiRaid.onMessage(message).catch(() => console.error('Anti-raid message check failed.'));
    handleMessage(message).catch((error) => console.error('Message handler failed:', error.message));
  });
  client.on('guildMemberAdd', member => {
    void memberWelcome.onJoin(member);
    if (config.antiRaidJoinMonitor) antiRaid.onJoin(member).catch(() => console.error('Anti-raid join check failed.'));
  });
  client.on('guildMemberRemove', member => { void memberWelcome.onLeave(member); });
  client.on('messageDelete', message => {
    attachmentMonitor.removeMessage(message).catch(() => console.error('Deleted attachment repost failed.'));
  });
  client.on('messageDeleteBulk', messages => {
    for (const message of messages.values()) attachmentMonitor.removeMessage(message).catch(() => console.error('Deleted attachment repost failed.'));
  });
  client.on('error', (error) => console.error('Discord client error:', error.message));
  const isReady = trackDiscordReadiness(client);
  client.on('interactionCreate', (interaction) => {
    (async () => {
      if (!await handleLoaderSelection(interaction) && !await handleLuraphVersionSelection(interaction) && !await setup.interaction(interaction)) {
        if (!await handleSuggestion(interaction)) {
          if (!await decorator.interaction(interaction)) {
            if (!await handleHelpPage(interaction)) await handleObfuscatorSelection(interaction);
          }
        }
      }
    })()
      .catch(error => console.error('Interaction handler failed:', error?.code || 'UNAVAILABLE'));
  });
  const stopWatchdog = startReadinessWatchdog({
    isReady,
    onTimeout: () => { console.error('Discord has been unready for 10 minutes; exiting for restart.'); process.exit(1); },
  });
  let healthServer;
  try {
    if (process.env.PORT !== undefined) {
      const raw = process.env.PORT;
      if (!/^[1-9]\d*$/.test(raw) || Number(raw) > 65535) throw new Error('PORT must be a valid TCP port.');
      healthServer = await startHealthServer({ port: Number(raw), isReady, commit: process.env.RAILWAY_GIT_COMMIT_SHA });
      // Avoid hiding server errors or exposing request details.
      healthServer.on('error', error => { console.error('Health server error:', error.message); process.exit(1); });
    }
    await client.login(config.token);
  } catch (error) {
    stopWatchdog();
    stopUpdateRetry();
    memberWelcome.stop();
    if (healthServer) await new Promise(resolve => healthServer.close(resolve));
    client.destroy();
    throw error;
  }
  const shutdown = () => {
    stopWatchdog();
    stopUpdateRetry();
    memberWelcome.stop();
    client.destroy();
    if (healthServer) healthServer.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) {
  start().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  internalFailureNotice,
  withComponentsV2Flag,
  clydeReviewNote,
  engineReviewNote,
  f77FailureLog,
  exfuscatorFailureLog,
  handleMessage,
  sendResult,
  handleSuggestion,
  handleObfuscatorSelection,
  handleLoaderSelection,
  buildLoaderPicker,
  outputExtensionFor,
  safeOutputName,
  userError,
  detectEngine,
  engineForFamily,
  IS_COMPONENTS_V2,
  isToolCommand,
  LURAPH_SELECTABLE_VERSIONS,
  isLuraphVersionSelectable,
};
