package com.soundwave.ott.data.repository

import android.content.SharedPreferences
import com.soundwave.ott.data.local.DownloadDao
import com.soundwave.ott.data.local.DownloadedEpisodeEntity
import com.soundwave.ott.data.local.PlaybackProgressEntity
import com.soundwave.ott.data.local.ProgressDao
import com.soundwave.ott.data.model.*
import com.soundwave.ott.data.remote.PodcastApi
import com.soundwave.ott.di.AppModule
import com.soundwave.ott.media.EpisodeDownloadService
import kotlinx.coroutines.flow.Flow
import java.time.Instant
import javax.inject.Inject
import javax.inject.Named
import javax.inject.Singleton

sealed interface StreamAccessResult {
    data class Allowed(val streamUrl: String, val expiresAt: String) : StreamAccessResult
    data object PaywallRequired : StreamAccessResult
    data class Failure(val message: String) : StreamAccessResult
}

@Singleton
class PodcastRepository @Inject constructor(
    private val api: PodcastApi,
    private val downloadDao: DownloadDao,
    private val progressDao: ProgressDao,
    @Named("secure_prefs") private val prefs: SharedPreferences
) {
    val offlineDownloads: Flow<List<DownloadedEpisodeEntity>> = downloadDao.observeAll()

    suspend fun login(email: String, password: String): Result<UserDto> = runCatching {
        val resp = api.login(LoginRequest(email, password))
        prefs.edit()
            .putString(AppModule.KEY_ACCESS_TOKEN, resp.accessToken)
            .putString(AppModule.KEY_REFRESH_TOKEN, resp.refreshToken)
            .apply()
        resp.user
    }

    fun logout() {
        prefs.edit()
            .remove(AppModule.KEY_ACCESS_TOKEN)
            .remove(AppModule.KEY_REFRESH_TOKEN)
            .apply()
    }

    suspend fun fetchHome(): Result<HomeResponse> = runCatching { api.getHome() }

    suspend fun fetchShowDetail(showId: String): Result<ShowDetailResponse> = runCatching {
        api.getShowDetail(showId)
    }

    suspend fun search(query: String, tier: String? = null, sort: String = "newest"): Result<SearchResponse> =
        runCatching { api.search(query, tier, sort = sort) }

    suspend fun requestPlaybackStream(episodeId: String): StreamAccessResult {
        // Check local offline copy & server-issued lease first
        val local = downloadDao.getById(episodeId)
        if (local != null) {
            return if (EpisodeDownloadService.isOfflineLeaseValid(local)) {
                StreamAccessResult.Allowed("file://${local.localFilePath}", "offline-lease")
            } else {
                StreamAccessResult.PaywallRequired
            }
        }
        return try {
            val stream = api.getStreamUrl(episodeId)
            StreamAccessResult.Allowed(stream.streamUrl, stream.expiresAt)
        } catch (e: retrofit2.HttpException) {
            if (e.code() == 403) StreamAccessResult.PaywallRequired
            else StreamAccessResult.Failure(e.message())
        } catch (e: Exception) {
            StreamAccessResult.Failure(e.message ?: "Network error")
        }
    }

    suspend fun requestDownloadLease(episode: EpisodeDto, deviceId: String): Result<DownloadLeaseResponse> =
        runCatching {
            val lease = api.getDownloadLease(episode.id, DownloadLeaseRequest(deviceId))
            val expiryMs = lease.leaseExpiresAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
            downloadDao.upsert(
                DownloadedEpisodeEntity(
                    episodeId = episode.id,
                    showId = episode.showId,
                    showTitle = episode.showTitle ?: "",
                    title = episode.title,
                    durationSec = episode.durationSec,
                    accessTier = episode.accessTier.name,
                    localFilePath = "episodes/${episode.id}.enc",
                    isEncrypted = lease.isEncrypted,
                    leaseExpiresAtEpochMs = expiryMs,
                    downloadedAtEpochMs = System.currentTimeMillis(),
                    sizeBytes = 0L
                )
            )
            lease
        }

    suspend fun saveProgress(episodeId: String, positionSec: Int, completed: Boolean) {
        progressDao.upsert(
            PlaybackProgressEntity(
                episodeId = episodeId,
                positionSec = positionSec,
                completed = completed,
                updatedAtEpochMs = System.currentTimeMillis()
            )
        )
        runCatching { api.saveProgress(episodeId, ProgressRequest(positionSec, completed)) }
    }

    suspend fun toggleFavourite(episode: EpisodeDto): Result<Unit> = runCatching {
        if (episode.isFavourite) api.removeFavourite("EPISODE", episode.id)
        else api.addFavourite(FavouriteRequest("EPISODE", episode.id))
    }

    suspend fun fetchFavourites(): Result<FavouritesResponse> = runCatching { api.getFavourites() }

    suspend fun fetchPlaylists(): Result<PlaylistsResponse> = runCatching { api.getPlaylists() }

    suspend fun createPlaylist(name: String): Result<PlaylistSummaryDto> =
        runCatching { api.createPlaylist(CreatePlaylistRequest(name)) }

    suspend fun addEpisodeToPlaylist(playlistId: String, episodeId: String): Result<Unit> =
        runCatching { api.addPlaylistItem(playlistId, AddPlaylistItemRequest(episodeId)) }

    suspend fun reorderPlaylist(playlistId: String, episodeIds: List<String>): Result<Unit> =
        runCatching { api.reorderPlaylist(playlistId, ReorderPlaylistRequest(episodeIds)) }

    suspend fun fetchPlans(): Result<PlansResponse> = runCatching { api.getPlans() }

    suspend fun onSubscriptionExpired() {
        downloadDao.expireAllLockedLeases(System.currentTimeMillis())
    }
}
