package com.soundwave.ott.data.model

import kotlinx.serialization.Serializable

@Serializable
enum class AccessTier { FREE, LOCKED }

@Serializable
enum class SubscriptionStatus {
    GUEST,
    FREE,
    FREE_TRIAL,
    ACTIVE,
    GRACE_PERIOD,
    CANCELLED_PENDING_END,
    EXPIRED,
    REVOKED
}

@Serializable
data class EntitlementDto(
    val status: SubscriptionStatus = SubscriptionStatus.GUEST,
    val hasPremiumAccess: Boolean = false,
    val isTrial: Boolean = false,
    val trialEligible: Boolean = true,
    val planId: String? = null,
    val currentPeriodEnd: String? = null,
    val autoRenew: Boolean = false
)

@Serializable
data class UserDto(
    val id: String,
    val email: String,
    val displayName: String,
    val role: String,
    val hasUsedTrial: Boolean,
    val entitlement: EntitlementDto
)

@Serializable
data class AuthResponse(
    val accessToken: String,
    val refreshToken: String,
    val expiresInSec: Int,
    val user: UserDto
)

@Serializable
data class LoginRequest(val email: String, val password: String)

@Serializable
data class RegisterRequest(val email: String, val password: String, val displayName: String)

@Serializable
data class CategoryDto(val id: String, val slug: String, val name: String)

@Serializable
data class ShowDto(
    val id: String,
    val title: String,
    val host: String,
    val description: String,
    val coverUrl: String? = null,
    val language: String = "en",
    val isFeatured: Boolean = false,
    val categories: List<String> = emptyList(),
    val categoryNames: List<String> = emptyList(),
    val episodeCount: Int = 0,
    val lockedEpisodeCount: Int = 0,
    val isFollowing: Boolean = false,
    val isFavourite: Boolean = false
)

@Serializable
data class EpisodeDto(
    val id: String,
    val showId: String,
    val showTitle: String? = null,
    val showCoverUrl: String? = null,
    val seasonNo: Int = 1,
    val episodeNo: Int = 1,
    val title: String,
    val description: String = "",
    val durationSec: Int = 0,
    val accessTier: AccessTier = AccessTier.FREE,
    val playCount: Long = 0,
    val publishedAt: String = "",
    val canPlay: Boolean = false,
    val canDownload: Boolean = false,
    val lockReason: String? = null,
    val previewUrl: String? = null,
    val isFavourite: Boolean = false,
    val positionSec: Int = 0,
    val completed: Boolean = false
)

@Serializable
data class HomeResponse(
    val entitlement: EntitlementDto,
    val categories: List<CategoryDto>,
    val continueListening: List<EpisodeDto>,
    val featuredShows: List<ShowDto>,
    val trendingShows: List<ShowDto>,
    val latestEpisodes: List<EpisodeDto>
)

@Serializable
data class ShowsResponse(val shows: List<ShowDto>)

@Serializable
data class ShowDetailResponse(
    val show: ShowDto,
    val episodes: List<EpisodeDto>,
    val entitlement: EntitlementDto
)

@Serializable
data class SearchResponse(
    val query: String,
    val shows: List<ShowDto>,
    val episodes: List<EpisodeDto>
)

@Serializable
data class StreamUrlResponse(
    val episodeId: String,
    val accessTier: AccessTier,
    val streamUrl: String,
    val expiresAt: String
)

@Serializable
data class DownloadLeaseRequest(val deviceId: String)

@Serializable
data class DownloadLeaseResponse(
    val episodeId: String,
    val accessTier: AccessTier,
    val downloadUrl: String,
    val downloadUrlExpiresAt: String,
    val isEncrypted: Boolean,
    val encryptionAlgorithm: String? = null,
    val contentKeyBase64: String? = null,
    val leaseToken: String,
    val leaseExpiresAt: String? = null
)

@Serializable
data class ProgressRequest(val positionSec: Int, val completed: Boolean = false)

@Serializable
data class FavouriteRequest(val entityType: String, val entityId: String)

@Serializable
data class FavouritesResponse(
    val shows: List<ShowDto>,
    val episodes: List<EpisodeDto>
)

@Serializable
data class PlaylistSummaryDto(
    val id: String,
    val name: String,
    val description: String = "",
    val episodeCount: Int = 0
)

@Serializable
data class PlaylistsResponse(val playlists: List<PlaylistSummaryDto>)

@Serializable
data class PlaylistDetailResponse(
    val id: String,
    val name: String,
    val description: String = "",
    val episodes: List<EpisodeDto>
)

@Serializable
data class CreatePlaylistRequest(val name: String, val description: String = "")

@Serializable
data class AddPlaylistItemRequest(val episodeId: String)

@Serializable
data class ReorderPlaylistRequest(val episodeIds: List<String>)

@Serializable
data class PlanDto(
    val id: String,
    val playProductId: String,
    val playBasePlanId: String,
    val playOfferId: String? = null,
    val name: String,
    val description: String,
    val priceCents: Int,
    val currency: String,
    val billingPeriod: String,
    val trialDays: Int
)

@Serializable
data class PlansResponse(val trialEligible: Boolean, val plans: List<PlanDto>)

@Serializable
data class VerifyPurchaseRequest(
    val planId: String,
    val purchaseToken: String,
    val requestTrial: Boolean = true
)

@Serializable
data class VerifyPurchaseResponse(val verified: Boolean, val entitlement: EntitlementDto)
