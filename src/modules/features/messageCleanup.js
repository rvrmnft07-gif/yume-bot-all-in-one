import { getModuleConfig, isModuleEnabled } from '../registry.js';
import { loadState } from '../../storage.js';

const cleanupTimers = new Map();

function getResponsePayload(value) {
  if (typeof value === 'string') return { content: value };
  return value && typeof value === 'object' ? value : {};
}

function hasComponents(payload, message) {
  return Boolean((payload.components?.length || 0) || (message?.components?.length || 0));
}

function isEphemeral(payload, message, deferredEphemeral) {
  return Boolean(payload.ephemeral || deferredEphemeral || message?.flags?.has?.(64));
}

export function isCleanupEligible(payloadValue, message = null, deferredEphemeral = false) {
  const payload = getResponsePayload(payloadValue);
  if (message?.pinned || hasComponents(payload, message)) return false;
  if (isEphemeral(payload, message, deferredEphemeral)) return true;
  return Boolean(
    payload.content &&
    !payload.embeds?.length &&
    !payload.files?.length &&
    !message?.embeds?.length &&
    !message?.attachments?.size,
  );
}

export function scheduleMessageCleanup(message, delayMinutes, fallbackDelete = null) {
  if (!message?.id || typeof message.delete !== 'function') return false;
  const key = `${message.guildId || message.guild?.id || 'ephemeral'}:${message.id}`;
  const oldTimer = cleanupTimers.get(key);
  if (oldTimer) clearTimeout(oldTimer);

  const delayMs = Math.max(1, Math.min(1440, Number(delayMinutes) || 5)) * 60_000;
  const timer = setTimeout(async () => {
    cleanupTimers.delete(key);
    try {
      await message.delete();
    } catch {
      await fallbackDelete?.().catch?.(() => {});
    }
  }, delayMs);
  timer.unref?.();
  cleanupTimers.set(key, timer);
  return true;
}

async function getCleanupPolicy(guildId) {
  if (!guildId) return null;
  const state = await loadState();
  if (!isModuleEnabled(state, 'message_cleanup')) return null;
  const config = getModuleConfig(state, 'message_cleanup');
  if (config.enabled === false) return null;
  return { delayMinutes: Math.max(1, Math.min(1440, Number(config.delayMinutes) || 5)) };
}

export async function handleBotMessageCleanup(message) {
  if (!message?.guild || !message.author?.bot || message.webhookId) return false;
  if (!isCleanupEligible({ content: message.content }, message)) return false;
  const policy = await getCleanupPolicy(message.guild.id);
  if (!policy) return false;
  return scheduleMessageCleanup(message, policy.delayMinutes);
}

function getReturnedMessage(result) {
  if (typeof result?.delete === 'function') return result;
  if (typeof result?.resource?.message?.delete === 'function') return result.resource.message;
  return null;
}

/** Attach automatic cleanup to short, non-persistent interaction replies. */
export function installInteractionCleanup(interaction) {
  if (!interaction || interaction.__yumeCleanupInstalled) return;
  interaction.__yumeCleanupInstalled = true;
  let deferredEphemeral = false;

  if (typeof interaction.deferReply === 'function') {
    const originalDeferReply = interaction.deferReply.bind(interaction);
    interaction.deferReply = (...args) => {
      const payload = getResponsePayload(args[0]);
      deferredEphemeral = Boolean(payload.ephemeral);
      return originalDeferReply(...args);
    };
  }

  for (const method of ['reply', 'editReply', 'followUp']) {
    if (typeof interaction[method] !== 'function') continue;
    const original = interaction[method].bind(interaction);
    interaction[method] = async (...args) => {
      const result = await original(...args);
      try {
        const payload = getResponsePayload(args[0]);
        const policy = await getCleanupPolicy(interaction.guildId || interaction.guild?.id);
        if (!policy || !isCleanupEligible(payload, null, method === 'editReply' && deferredEphemeral)) {
          return result;
        }

        let message = getReturnedMessage(result);
        if (!message && method !== 'followUp' && typeof interaction.fetchReply === 'function') {
          message = await interaction.fetchReply().catch(() => null);
        }
        if (!isCleanupEligible(payload, message, method === 'editReply' && deferredEphemeral)) return result;

        const fallbackDelete = method === 'followUp'
          ? null
          : () => interaction.deleteReply?.();
        scheduleMessageCleanup(message, policy.delayMinutes, fallbackDelete);
      } catch (error) {
        console.warn('[MESSAGE_CLEANUP]', error.message);
      }
      return result;
    };
  }
}
