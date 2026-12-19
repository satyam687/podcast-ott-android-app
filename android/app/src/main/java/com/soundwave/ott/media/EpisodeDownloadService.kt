package com.soundwave.ott.media

import android.app.Notification
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.offline.Download
import androidx.media3.exoplayer.offline.DownloadManager
import androidx.media3.exoplayer.offline.DownloadService
import androidx.media3.exoplayer.scheduler.Scheduler
import com.soundwave.ott.data.local.DownloadedEpisodeEntity

/**
 * Media3 offline download service shell for managing queued/active/paused downloads.
 * Wire a shared DatabaseProvider + SimpleCache + DataSource.Factory in your Hilt MediaModule
 * using the AES-256-GCM content key returned by POST /v1/episodes/{id}/download-lease.
 */
@UnstableApi
class EpisodeDownloadService : DownloadService(
    DOWNLOAD_NOTIFICATION_ID,
    DEFAULT_FOREGROUND_NOTIFICATION_UPDATE_INTERVAL,
    DOWNLOAD_CHANNEL_ID,
    android.R.string.ok,
    0
) {
    override fun getDownloadManager(): DownloadManager {
        error("Provide shared Media3 DownloadManager instance via Hilt EntryPoint")
    }

    override fun getScheduler(): Scheduler? = null

    override fun getForegroundNotification(
        downloads: MutableList<Download>,
        notMetRequirements: Int
    ): Notification {
        return Notification.Builder(this, DOWNLOAD_CHANNEL_ID)
            .setContentTitle("Downloading episodes")
            .setContentText("${downloads.size} episode(s) in queue")
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .build()
    }

    companion object {
        const val DOWNLOAD_NOTIFICATION_ID = 4201
        const val DOWNLOAD_CHANNEL_ID = "soundwave_downloads"

        /**
         * Verifies whether a downloaded episode is permitted to play offline right now.
         * FREE episodes never expire; LOCKED episodes require an unexpired server lease.
         */
        fun isOfflineLeaseValid(entity: DownloadedEpisodeEntity, nowEpochMs: Long = System.currentTimeMillis()): Boolean {
            if (entity.accessTier == "FREE") return true
            val expiry = entity.leaseExpiresAtEpochMs ?: return false
            return expiry > nowEpochMs
        }
    }
}
