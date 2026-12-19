package com.soundwave.ott

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LibraryMusic
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import com.soundwave.ott.data.model.*
import com.soundwave.ott.ui.screens.*
import com.soundwave.ott.ui.theme.SoundWaveTheme
import dagger.hilt.android.AndroidEntryPoint

private enum class OttTab(val label: String) {
    HOME("Home"),
    SEARCH("Search"),
    LIBRARY("Library"),
    PROFILE("Profile")
}

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            SoundWaveTheme {
                SoundWaveAppScaffold()
            }
        }
    }
}

@Composable
private fun SoundWaveAppScaffold() {
    var selectedTab by remember { mutableStateOf(OttTab.HOME) }
    var searchQuery by remember { mutableStateOf("") }
    var freeOnly by remember { mutableStateOf(false) }
    var showPaywall by remember { mutableStateOf(false) }
    var activeEpisode by remember { mutableStateOf<EpisodeDto?>(null) }
    var isPlaying by remember { mutableStateOf(false) }
    var entitlement by remember {
        mutableStateOf(EntitlementDto(status = SubscriptionStatus.FREE, hasPremiumAccess = false, trialEligible = true))
    }

    // Wire to ViewModel backed by PodcastApi + Room + BillingManager in production
    val sampleCategories = remember {
        listOf(
            CategoryDto("cat-tech", "technology", "Technology"),
            CategoryDto("cat-crime", "true-crime", "True Crime"),
            CategoryDto("cat-biz", "business", "Business"),
            CategoryDto("cat-well", "wellness", "Wellness")
        )
    }
    val sampleShows = remember {
        listOf(
            ShowDto("show-signal", "Signal & Noise", "Elena Navarro", "AI & mobile systems", episodeCount = 2, lockedEpisodeCount = 1),
            ShowDto("show-midnight", "Midnight Ledger", "David Chen", "Investigative true crime", episodeCount = 3, lockedEpisodeCount = 2)
        )
    }
    val sampleEpisodes = remember(entitlement.hasPremiumAccess) {
        listOf(
            EpisodeDto("ep-signal-1", "show-signal", "Signal & Noise", title = "Designing Offline-First Audio Apps", durationSec = 1840, accessTier = AccessTier.FREE, canPlay = true, canDownload = true),
            EpisodeDto("ep-signal-2", "show-signal", "Signal & Noise", title = "Bonus: Encrypted Downloads & Leases", durationSec = 2150, accessTier = AccessTier.LOCKED, canPlay = entitlement.hasPremiumAccess, canDownload = entitlement.hasPremiumAccess)
        )
    }

    val handleEpisodePlay: (EpisodeDto) -> Unit = { ep ->
        if (ep.canPlay) {
            activeEpisode = ep
            isPlaying = true
        } else {
            showPaywall = true
        }
    }

    Scaffold(
        bottomBar = {
            Column {
                activeEpisode?.let { ep ->
                    MiniPlayerBar(ep, isPlaying) { isPlaying = !isPlaying }
                }
                NavigationBar {
                    OttTab.entries.forEach { tab ->
                        val icon = when (tab) {
                            OttTab.HOME -> Icons.Filled.Home
                            OttTab.SEARCH -> Icons.Filled.Search
                            OttTab.LIBRARY -> Icons.Filled.LibraryMusic
                            OttTab.PROFILE -> Icons.Filled.Person
                        }
                        NavigationBarItem(
                            selected = selectedTab == tab,
                            onClick = { selectedTab = tab },
                            icon = { Icon(icon, contentDescription = tab.label) },
                            label = { Text(tab.label) }
                        )
                    }
                }
            }
        }
    ) { innerPadding ->
        Box(Modifier.padding(innerPadding)) {
            when (selectedTab) {
                OttTab.HOME -> HomeScreen(
                    shows = sampleShows,
                    categories = sampleCategories,
                    latestEpisodes = sampleEpisodes,
                    onShowClick = {},
                    onEpisodePlay = handleEpisodePlay,
                    onEpisodeDownload = { if (!it.canDownload) showPaywall = true },
                    onEpisodeFavourite = {},
                    onAddToPlaylist = {}
                )
                OttTab.SEARCH -> SearchScreen(
                    query = searchQuery,
                    freeOnly = freeOnly,
                    episodes = sampleEpisodes.filter {
                        (!freeOnly || it.accessTier == AccessTier.FREE) &&
                            (searchQuery.isBlank() || it.title.contains(searchQuery, ignoreCase = true))
                    },
                    onQueryChange = { searchQuery = it },
                    onToggleFreeOnly = { freeOnly = !freeOnly },
                    onEpisodePlay = handleEpisodePlay,
                    onEpisodeDownload = { if (!it.canDownload) showPaywall = true },
                    onEpisodeFavourite = {},
                    onAddToPlaylist = {}
                )
                OttTab.LIBRARY -> LibraryScreen(
                    favourites = sampleEpisodes.filter { it.isFavourite },
                    playlists = listOf(PlaylistSummaryDto("pl-1", "Morning Commute", episodeCount = 2)),
                    onCreatePlaylist = {},
                    onEpisodePlay = handleEpisodePlay,
                    onEpisodeDownload = {},
                    onEpisodeFavourite = {},
                    onAddToPlaylist = {}
                )
                OttTab.PROFILE -> ProfileScreen(
                    entitlement = entitlement,
                    onOpenPaywall = { showPaywall = true },
                    onRestorePurchases = {}
                )
            }
        }
    }

    if (showPaywall) {
        PaywallDialog(
            trialEligible = entitlement.trialEligible,
            onStartSubscription = {
                entitlement = entitlement.copy(
                    status = SubscriptionStatus.FREE_TRIAL,
                    hasPremiumAccess = true,
                    isTrial = true,
                    trialEligible = false
                )
                showPaywall = false
            },
            onDismiss = { showPaywall = false }
        )
    }
}
