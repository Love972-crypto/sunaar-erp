package com.anvatrix.sunaar;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;

public class OccasionReminderJob extends JobService {
    static final String OPEN_OWNER = "occasionReminderOwner";
    static final int JOB = 6261;
    static final int NOTICE = 6262;
    static final String CHANNEL = "occasion_preparation";
    private volatile Thread worker;

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences("occasion_reminders", MODE_PRIVATE);
    }

    static String istDay(int offset) {
        TimeZone india = TimeZone.getTimeZone("Asia/Kolkata");
        Calendar day = Calendar.getInstance(india);
        day.add(Calendar.DAY_OF_MONTH, offset);
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        fmt.setTimeZone(india);
        return fmt.format(day.getTime());
    }

    static void channel(Context ctx) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Occasion reminders", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
            ctx.getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
    }

    static boolean allowed(Context ctx) {
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT < 26) return true;
        NotificationChannel channel = ctx.getSystemService(NotificationManager.class).getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static synchronized void clear(Context ctx, String owner) {
        ((JobScheduler) ctx.getSystemService(JOB_SCHEDULER_SERVICE)).cancel(JOB);
        NotificationManagerCompat.from(ctx).cancel(NOTICE);
        prefs(ctx).edit().clear().putString("owner", owner).apply();
    }

    static synchronized boolean schedule(Context ctx, String owner, String grant, String endpoint) {
        SharedPreferences state = prefs(ctx);
        if (!owner.equals(state.getString("owner", "")) || owner.isEmpty() || !allowed(ctx)) return false;
        JobScheduler jobs = (JobScheduler)ctx.getSystemService(JOB_SCHEDULER_SERVICE);
        boolean scheduled = false;
        for (JobInfo active : jobs.getAllPendingJobs()) if (active.getId() == JOB) scheduled = true;
        state.edit().putString("grant", grant).putString("endpoint", endpoint).apply();
        if (scheduled) return true;
        JobInfo job = new JobInfo.Builder(JOB, new ComponentName(ctx, OccasionReminderJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
                .setPeriodic(2L * 60 * 60 * 1000).build();
        try {
            if (jobs.schedule(job) == JobScheduler.RESULT_SUCCESS) return true;
        } catch (IllegalArgumentException | IllegalStateException | SecurityException unavailable) {
            // Some Android policies disable background work. Keep the in-app list usable.
        }
        clear(ctx, owner);
        return false;
    }

    static synchronized String present(Context ctx, String owner, String day, String occasion, int count, boolean repeatTest) {
        SharedPreferences state = prefs(ctx);
        if (owner.isEmpty() || !owner.equals(state.getString("owner", "")) || !state.contains("grant")
                || !istDay(0).equals(day) || !istDay(1).equals(occasion)) return "stale";
        NotificationManagerCompat manager = NotificationManagerCompat.from(ctx);
        if (count <= 0) { manager.cancel(NOTICE); return "empty"; }
        if (!allowed(ctx)) return "blocked";
        if (!repeatTest && day.equals(state.getString("lastNotice", ""))) return "already_shown";
        Intent open = new Intent(ctx, MainActivity.class).putExtra(OPEN_OWNER, owner).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(ctx, NOTICE, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Calendar midnight = Calendar.getInstance(TimeZone.getTimeZone("Asia/Kolkata"));
        midnight.add(Calendar.DAY_OF_MONTH, 1);
        midnight.set(Calendar.HOUR_OF_DAY, 0);
        midnight.set(Calendar.MINUTE, 0);
        midnight.set(Calendar.SECOND, 0);
        midnight.set(Calendar.MILLISECOND, 0);
        Notification note = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_occasion_reminder).setContentTitle("Tomorrow’s occasions")
                .setContentText("Open your ERP call list to prepare for tomorrow.")
                .setVisibility(NotificationCompat.VISIBILITY_SECRET).setContentIntent(tap)
                .setAutoCancel(true).setOnlyAlertOnce(!repeatTest)
                .setTimeoutAfter(Math.max(1, midnight.getTimeInMillis() - System.currentTimeMillis())).build();
        try {
            manager.notify(NOTICE, note);
            state.edit().putString("lastNotice", day).apply();
            return "posted";
        } catch (SecurityException ignored) {
            return "blocked";
        }
    }

    // The pilot's manual test and the scheduled job use the same revocable grant,
    // API count and notification. Only an explicit local test may re-alert today.
    static String refresh(Context ctx, String owner, boolean repeatTest) {
        SharedPreferences state = prefs(ctx);
        String endpoint;
        String grant;
        synchronized (OccasionReminderJob.class) {
            if (owner.isEmpty() || !owner.equals(state.getString("owner", ""))) return "stale";
            endpoint = state.getString("endpoint", "");
            grant = state.getString("grant", "");
            if (repeatTest && !("com.anvatrix.sunaar.pilot.sector22".equals(ctx.getPackageName()) &&
                    "http://127.0.0.1:49313/api/mobile/reminder-count".equals(endpoint))) return "disabled";
            if (grant.isEmpty()) return "disabled";
            if (!allowed(ctx)) return "blocked";
            if (!repeatTest && istDay(0).equals(state.getString("lastNotice", ""))) return "already_shown";
        }
        HttpURLConnection http = null;
        try {
            http = (HttpURLConnection)new URL(endpoint).openConnection();
            http.setInstanceFollowRedirects(false);
            http.setConnectTimeout(12000);
            http.setReadTimeout(20000);
            http.setRequestProperty("Authorization", "Bearer " + grant);
            int status = http.getResponseCode();
            if (status == 401 || status == 403) {
                synchronized (OccasionReminderJob.class) {
                    if (grant.equals(state.getString("grant", "")) && owner.equals(state.getString("owner", ""))) clear(ctx, owner);
                }
                return "expired";
            }
            if (status != 200) return status >= 500 || status == 429 ? "retry" : "unavailable";
            try (BufferedReader in = new BufferedReader(new InputStreamReader(http.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder json = new StringBuilder();
                char[] buf = new char[256];
                int size;
                while ((size = in.read(buf)) != -1 && json.length() < 2048) json.append(buf, 0, size);
                JSONObject response = new JSONObject(json.toString());
                synchronized (OccasionReminderJob.class) {
                    if (!grant.equals(state.getString("grant", ""))) return "stale";
                    return present(ctx, owner, response.getString("business_date"), response.getString("occasion_date"),
                            response.getInt("total"), repeatTest);
                }
            }
        } catch (Exception unavailable) {
            return "retry";
        } finally {
            if (http != null) http.disconnect();
        }
    }

    @Override public boolean onStartJob(JobParameters params) {
        worker = new Thread(() -> {
            String result = refresh(this, prefs(this).getString("owner", ""), false);
            if (!Thread.currentThread().isInterrupted()) jobFinished(params, "retry".equals(result));
        }, "occasion-reminder-count");
        worker.start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        if (worker != null) worker.interrupt();
        return true;
    }
}

