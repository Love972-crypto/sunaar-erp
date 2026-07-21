import cron from 'node-cron';
import { closeStaleTrainingSessions } from '../services/training.service.js';

const TIME_ZONE = 'Asia/Kolkata';
let scheduledTask = null;

export const runTrainingSessionCleanupNow = async () => {
    const result = await closeStaleTrainingSessions();
    if (result.closed > 0) {
        console.log(`[training-session-cleanup] closed ${result.closed} stale session${result.closed === 1 ? '' : 's'}.`);
    }
    return result;
};

export const startTrainingSessionCleanupCron = () => {
    if (process.env.DISABLE_TRAINING_SESSION_CLEANUP === '1') {
        console.log('[training-session-cleanup] disabled by env flag.');
        return null;
    }
    if (scheduledTask) return scheduledTask;

    scheduledTask = cron.schedule('* * * * *', () => {
        runTrainingSessionCleanupNow().catch((error) => {
            console.warn('[training-session-cleanup] failed:', error.message);
        });
    }, { timezone: TIME_ZONE });
    console.log(`Cron scheduled: training session cleanup  '* * * * *'  TZ=${TIME_ZONE}`);
    return scheduledTask;
};
