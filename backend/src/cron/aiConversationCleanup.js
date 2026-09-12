import cron from 'node-cron';
import { purgeExpiredAiConversations } from '../services/aiConversationStore.service.js';

let scheduledTask = null;
let running = false;
export const runAiConversationCleanupNow = async () => {
    if (running) return { skipped: true };
    running = true;
    try {
        const result = await purgeExpiredAiConversations();
        if (result.deleted) console.log(`[ai-chat-cleanup] deleted ${result.deleted} expired conversations.`);
        return result;
    } finally { running = false; }
};

/** Runs even when Gemini is disabled: stored conversations still expire. */
export const startAiConversationCleanupCron = () => {
    if (scheduledTask) return scheduledTask;
    const cleanup = () => runAiConversationCleanupNow().catch((error) => {
        // Never log question text, evidence, credentials, or raw database errors.
        console.error('[ai-chat-cleanup] deletion failed; check AI schema and database availability.', {
            code: ['42P01', '3F000'].includes(error?.code) ? 'AI_STORAGE_NOT_READY' : 'AI_CLEANUP_FAILED',
        });
    });
    scheduledTask = cron.schedule('* * * * *', cleanup, { timezone: 'Asia/Kolkata' });
    void cleanup();
    return scheduledTask;
};
