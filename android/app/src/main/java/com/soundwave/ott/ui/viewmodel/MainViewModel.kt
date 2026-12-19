package com.soundwave.ott.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.soundwave.ott.billing.BillingManager
import com.soundwave.ott.data.local.DownloadedEpisodeEntity
import com.soundwave.ott.data.model.*
import com.soundwave.ott.data.repository.PodcastRepository
import com.soundwave.ott.data.repository.StreamAccessResult
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import javax.inject.Inject

data class MainUiState(
    val isLoading: Boolean = false,
    val error: String? = null,
    val entitlement: EntitlementDto = EntitlementDto(),
    val categories: List<CategoryDto> = emptyList(),
    val featuredShows: List<ShowDto> = emptyList(),
    val trendingShows: List<ShowDto> = emptyList(),
    val continueListening: List<EpisodeDto> = emptyList(),
    val latestEpisodes: List<EpisodeDto> = emptyList(),
    val searchQuery: String = "",
    val freeOnlyFilter: Boolean = false,
    val searchResults: List<EpisodeDto> = emptyList(),
    val favourites: List<EpisodeDto> = emptyList(),
    val playlists: List<PlaylistSummaryDto> = emptyList(),
    val downloads: List<DownloadedEpisodeEntity> = emptyList(),
    val plans: List<PlanDto> = emptyList(),
    val activeEpisode: EpisodeDto? = null,
    val activeStreamUrl: String? = null,
    val isPlaying: Boolean = false,
    val showPaywall: Boolean = false
)

@HiltViewModel
class MainViewModel @Inject constructor(
    private val repository: PodcastRepository,
    private val billingManager: BillingManager
) : ViewModel() {

    private val _uiState = MutableStateFlow(MainUiState(isLoading = true))
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            repository.offlineDownloads.collect { list ->
                _uiState.update { it.copy(downloads = list) }
            }
        }
        viewModelScope.launch {
            billingManager.entitlement.collect { ent ->
                _uiState.update { it.copy(entitlement = ent) }
                if (ent.status == SubscriptionStatus.EXPIRED || ent.status == SubscriptionStatus.REVOKED) {
                    repository.onSubscriptionExpired()
                }
            }
        }
        refreshAll()
    }

    fun refreshAll() {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, error = null) }
            repository.fetchHome().onSuccess { home ->
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        entitlement = home.entitlement,
                        categories = home.categories,
                        featuredShows = home.featuredShows,
                        trendingShows = home.trendingShows,
                        continueListening = home.continueListening,
                        latestEpisodes = home.latestEpisodes
                    )
                }
            }.onFailure { err ->
                _uiState.update { it.copy(isLoading = false, error = err.message) }
            }
            repository.fetchPlans().onSuccess { resp ->
                _uiState.update { it.copy(plans = resp.plans) }
            }
            repository.fetchFavourites().onSuccess { resp ->
                _uiState.update { it.copy(favourites = resp.episodes) }
            }
            repository.fetchPlaylists().onSuccess { resp ->
                _uiState.update { it.copy(playlists = resp.playlists) }
            }
            runSearch(_uiState.value.searchQuery, _uiState.value.freeOnlyFilter)
        }
    }

    fun onSearchQueryChanged(query: String) {
        _uiState.update { it.copy(searchQuery = query) }
        runSearch(query, _uiState.value.freeOnlyFilter)
    }

    fun toggleFreeOnlyFilter() {
        val next = !_uiState.value.freeOnlyFilter
        _uiState.update { it.copy(freeOnlyFilter = next) }
        runSearch(_uiState.value.searchQuery, next)
    }

    private fun runSearch(query: String, freeOnly: Boolean) {
        viewModelScope.launch {
            val tier = if (freeOnly) "FREE" else null
            repository.search(query, tier).onSuccess { resp ->
                _uiState.update { it.copy(searchResults = resp.episodes) }
            }
        }
    }

    fun playEpisode(episode: EpisodeDto) {
        viewModelScope.launch {
            when (val access = repository.requestPlaybackStream(episode.id)) {
                is StreamAccessResult.Allowed -> {
                    _uiState.update {
                        it.copy(
                            activeEpisode = episode,
                            activeStreamUrl = access.streamUrl,
                            isPlaying = true,
                            showPaywall = false
                        )
                    }
                }
                StreamAccessResult.PaywallRequired -> {
                    _uiState.update { it.copy(showPaywall = true) }
                }
                is StreamAccessResult.Failure -> {
                    _uiState.update { it.copy(error = access.message) }
                }
            }
        }
    }

    fun downloadEpisode(episode: EpisodeDto, deviceId: String = "android-device") {
        viewModelScope.launch {
            repository.requestDownloadLease(episode, deviceId)
                .onFailure { err ->
                    if (err is retrofit2.HttpException && err.code() == 403) {
                        _uiState.update { it.copy(showPaywall = true) }
                    } else {
                        _uiState.update { it.copy(error = err.message) }
                    }
                }
        }
    }

    fun toggleFavourite(episode: EpisodeDto) {
        viewModelScope.launch {
            repository.toggleFavourite(episode).onSuccess { refreshAll() }
        }
    }

    fun createPlaylist(name: String) {
        viewModelScope.launch {
            repository.createPlaylist(name).onSuccess { refreshAll() }
        }
    }

    fun openPaywall() {
        _uiState.update { it.copy(showPaywall = true) }
    }

    fun dismissPaywall() {
        _uiState.update { it.copy(showPaywall = false) }
    }

    fun restorePurchases() {
        billingManager.restorePurchases()
    }
}
