package com.soundwave.ott.data.remote

import com.soundwave.ott.data.model.*
import retrofit2.http.*

interface PodcastApi {

    @POST("v1/auth/register")
    suspend fun register(@Body body: RegisterRequest): AuthResponse

    @POST("v1/auth/login")
    suspend fun login(@Body body: LoginRequest): AuthResponse

    @GET("v1/me")
    suspend fun getMe(): UserDto

    @GET("v1/home")
    suspend fun getHome(): HomeResponse

    @GET("v1/shows")
    suspend fun getShows(@Query("category") category: String? = null): ShowsResponse

    @GET("v1/shows/{id}")
    suspend fun getShowDetail(@Path("id") id: String): ShowDetailResponse

    @POST("v1/shows/{id}/follow")
    suspend fun followShow(@Path("id") id: String)

    @DELETE("v1/shows/{id}/follow")
    suspend fun unfollowShow(@Path("id") id: String)

    @GET("v1/search")
    suspend fun search(
        @Query("q") query: String,
        @Query("tier") tier: String? = null,
        @Query("category") category: String? = null,
        @Query("sort") sort: String = "newest"
    ): SearchResponse

    @POST("v1/episodes/{id}/stream-url")
    suspend fun getStreamUrl(@Path("id") episodeId: String): StreamUrlResponse

    @POST("v1/episodes/{id}/download-lease")
    suspend fun getDownloadLease(
        @Path("id") episodeId: String,
        @Body body: DownloadLeaseRequest
    ): DownloadLeaseResponse

    @PUT("v1/episodes/{id}/progress")
    suspend fun saveProgress(
        @Path("id") episodeId: String,
        @Body body: ProgressRequest
    )

    @GET("v1/favourites")
    suspend fun getFavourites(): FavouritesResponse

    @POST("v1/favourites")
    suspend fun addFavourite(@Body body: FavouriteRequest)

    @DELETE("v1/favourites/{entityType}/{entityId}")
    suspend fun removeFavourite(
        @Path("entityType") entityType: String,
        @Path("entityId") entityId: String
    )

    @GET("v1/playlists")
    suspend fun getPlaylists(): PlaylistsResponse

    @POST("v1/playlists")
    suspend fun createPlaylist(@Body body: CreatePlaylistRequest): PlaylistSummaryDto

    @GET("v1/playlists/{id}")
    suspend fun getPlaylistDetail(@Path("id") id: String): PlaylistDetailResponse

    @DELETE("v1/playlists/{id}")
    suspend fun deletePlaylist(@Path("id") id: String)

    @POST("v1/playlists/{id}/items")
    suspend fun addPlaylistItem(
        @Path("id") playlistId: String,
        @Body body: AddPlaylistItemRequest
    )

    @DELETE("v1/playlists/{id}/items/{episodeId}")
    suspend fun removePlaylistItem(
        @Path("id") playlistId: String,
        @Path("episodeId") episodeId: String
    )

    @PUT("v1/playlists/{id}/reorder")
    suspend fun reorderPlaylist(
        @Path("id") playlistId: String,
        @Body body: ReorderPlaylistRequest
    )

    @GET("v1/subscription/plans")
    suspend fun getPlans(): PlansResponse

    @GET("v1/subscription/status")
    suspend fun getSubscriptionStatus(): EntitlementDto

    @POST("v1/subscription/verify-play-purchase")
    suspend fun verifyPlayPurchase(@Body body: VerifyPurchaseRequest): VerifyPurchaseResponse
}
