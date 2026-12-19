package com.soundwave.ott.data.local

import androidx.room.*
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "downloaded_episodes")
data class DownloadedEpisodeEntity(
    @PrimaryKey val episodeId: String,
    val showId: String,
    val showTitle: String,
    val title: String,
    val durationSec: Int,
    val accessTier: String,
    val localFilePath: String,
    val isEncrypted: Boolean,
    val leaseExpiresAtEpochMs: Long?,
    val downloadedAtEpochMs: Long,
    val sizeBytes: Long
)

@Entity(tableName = "playback_progress")
data class PlaybackProgressEntity(
    @PrimaryKey val episodeId: String,
    val positionSec: Int,
    val completed: Boolean,
    val updatedAtEpochMs: Long
)

@Dao
interface DownloadDao {
    @Query("SELECT * FROM downloaded_episodes ORDER BY downloadedAtEpochMs DESC")
    fun observeAll(): Flow<List<DownloadedEpisodeEntity>>

    @Query("SELECT * FROM downloaded_episodes WHERE episodeId = :episodeId LIMIT 1")
    suspend fun getById(episodeId: String): DownloadedEpisodeEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: DownloadedEpisodeEntity)

    @Query("DELETE FROM downloaded_episodes WHERE episodeId = :episodeId")
    suspend fun deleteById(episodeId: String)

    @Query("UPDATE downloaded_episodes SET leaseExpiresAtEpochMs = :newExpiryMs WHERE accessTier = 'LOCKED'")
    suspend fun expireAllLockedLeases(newExpiryMs: Long)
}

@Dao
interface ProgressDao {
    @Query("SELECT * FROM playback_progress WHERE episodeId = :episodeId LIMIT 1")
    suspend fun getById(episodeId: String): PlaybackProgressEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: PlaybackProgressEntity)
}

@Database(
    entities = [DownloadedEpisodeEntity::class, PlaybackProgressEntity::class],
    version = 1,
    exportSchema = false
)
abstract class LocalDatabase : RoomDatabase() {
    abstract fun downloadDao(): DownloadDao
    abstract fun progressDao(): ProgressDao
}
