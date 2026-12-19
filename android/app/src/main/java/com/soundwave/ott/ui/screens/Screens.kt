package com.soundwave.ott.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.soundwave.ott.data.model.*
import com.soundwave.ott.ui.theme.*

@Composable
fun AccessBadge(accessTier: AccessTier, canPlay: Boolean) {
    val label = when {
        accessTier == AccessTier.FREE -> "FREE"
        canPlay -> "UNLOCKED"
        else -> "LOCKED"
    }
    val tint = when {
        accessTier == AccessTier.FREE -> AccentGreen
        canPlay -> AccentPurple
        else -> AccentAmber
    }
    Text(
        text = label,
        color = tint,
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.Bold,
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(tint.copy(alpha = 0.16f))
            .padding(horizontal = 8.dp, vertical = 3.dp)
    )
}

@Composable
fun EpisodeRow(
    episode: EpisodeDto,
    onPlayClick: (EpisodeDto) -> Unit,
    onDownloadClick: (EpisodeDto) -> Unit,
    onFavouriteClick: (EpisodeDto) -> Unit,
    onAddToPlaylistClick: (EpisodeDto) -> Unit
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = SurfaceElevated),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onPlayClick(episode) }
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    AccessBadge(episode.accessTier, episode.canPlay)
                    Text(
                        text = "${episode.durationSec / 60} min",
                        style = MaterialTheme.typography.labelSmall,
                        color = TextMuted
                    )
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    text = episode.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                episode.showTitle?.let {
                    Text(text = it, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                }
            }
            IconButton(onClick = { onFavouriteClick(episode) }) {
                Icon(
                    imageVector = if (episode.isFavourite) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                    contentDescription = "Favourite",
                    tint = if (episode.isFavourite) AccentPurple else TextMuted
                )
            }
            IconButton(onClick = { onDownloadClick(episode) }) {
                Icon(Icons.Filled.Download, contentDescription = "Download", tint = TextMuted)
            }
            IconButton(onClick = { onAddToPlaylistClick(episode) }) {
                Icon(Icons.Filled.PlaylistAdd, contentDescription = "Add to playlist", tint = TextMuted)
            }
            IconButton(onClick = { onPlayClick(episode) }) {
                Icon(
                    imageVector = if (episode.canPlay) Icons.Filled.PlayArrow else Icons.Filled.Lock,
                    contentDescription = if (episode.canPlay) "Play" else "Locked episode",
                    tint = if (episode.canPlay) AccentPurple else AccentAmber
                )
            }
        }
    }
}

@Composable
fun HomeScreen(
    shows: List<ShowDto>,
    categories: List<CategoryDto>,
    latestEpisodes: List<EpisodeDto>,
    onShowClick: (ShowDto) -> Unit,
    onEpisodePlay: (EpisodeDto) -> Unit,
    onEpisodeDownload: (EpisodeDto) -> Unit,
    onEpisodeFavourite: (EpisodeDto) -> Unit,
    onAddToPlaylist: (EpisodeDto) -> Unit
) {
    LazyColumn(
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            Text("Discover Shows", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(categories) { cat ->
                    AssistChip(onClick = {}, label = { Text(cat.name) })
                }
            }
        }
        item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                items(shows) { show ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = SurfaceDark),
                        modifier = Modifier
                            .width(180.dp)
                            .clickable { onShowClick(show) }
                    ) {
                        Column(Modifier.padding(12.dp)) {
                            Text(show.title, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(show.host, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                            Spacer(Modifier.height(6.dp))
                            Text(
                                "${show.episodeCount} episodes · ${show.lockedEpisodeCount} locked",
                                style = MaterialTheme.typography.labelSmall,
                                color = AccentAmber
                            )
                        }
                    }
                }
            }
        }
        item {
            Text("Latest Episodes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }
        items(latestEpisodes, key = { it.id }) { ep ->
            EpisodeRow(ep, onEpisodePlay, onEpisodeDownload, onEpisodeFavourite, onAddToPlaylist)
        }
    }
}

@Composable
fun SearchScreen(
    query: String,
    freeOnly: Boolean,
    episodes: List<EpisodeDto>,
    onQueryChange: (String) -> Unit,
    onToggleFreeOnly: () -> Unit,
    onEpisodePlay: (EpisodeDto) -> Unit,
    onEpisodeDownload: (EpisodeDto) -> Unit,
    onEpisodeFavourite: (EpisodeDto) -> Unit,
    onAddToPlaylist: (EpisodeDto) -> Unit
) {
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        OutlinedTextField(
            value = query,
            onValueChange = onQueryChange,
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
            placeholder = { Text("Search shows, hosts, episodes...") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        FilterChip(
            selected = freeOnly,
            onClick = onToggleFreeOnly,
            label = { Text("Free episodes only") }
        )
        Spacer(Modifier.height(12.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            items(episodes, key = { it.id }) { ep ->
                EpisodeRow(ep, onEpisodePlay, onEpisodeDownload, onEpisodeFavourite, onAddToPlaylist)
            }
        }
    }
}

@Composable
fun LibraryScreen(
    favourites: List<EpisodeDto>,
    playlists: List<PlaylistSummaryDto>,
    onCreatePlaylist: (String) -> Unit,
    onEpisodePlay: (EpisodeDto) -> Unit,
    onEpisodeDownload: (EpisodeDto) -> Unit,
    onEpisodeFavourite: (EpisodeDto) -> Unit,
    onAddToPlaylist: (EpisodeDto) -> Unit
) {
    var newPlaylistName by remember { mutableStateOf("") }
    LazyColumn(
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Text("Personal Playlists", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = newPlaylistName,
                    onValueChange = { newPlaylistName = it },
                    placeholder = { Text("New playlist name") },
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                Button(onClick = {
                    if (newPlaylistName.isNotBlank()) {
                        onCreatePlaylist(newPlaylistName.trim())
                        newPlaylistName = ""
                    }
                }) { Text("Create") }
            }
        }
        items(playlists, key = { it.id }) { pl ->
            Card(colors = CardDefaults.cardColors(containerColor = SurfaceElevated), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.QueueMusic, contentDescription = null, tint = AccentPurple)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text(pl.name, fontWeight = FontWeight.SemiBold)
                        Text("${pl.episodeCount} episodes", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                    }
                }
            }
        }
        item {
            Spacer(Modifier.height(8.dp))
            Text("Favourites", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }
        items(favourites, key = { it.id }) { ep ->
            EpisodeRow(ep, onEpisodePlay, onEpisodeDownload, onEpisodeFavourite, onAddToPlaylist)
        }
    }
}

@Composable
fun ProfileScreen(
    entitlement: EntitlementDto,
    onOpenPaywall: () -> Unit,
    onRestorePurchases: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text("Account & Subscription", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Card(colors = CardDefaults.cardColors(containerColor = SurfaceElevated), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Plan Status: ${entitlement.status}", fontWeight = FontWeight.Bold)
                Text(
                    if (entitlement.hasPremiumAccess) "All locked shows and offline leases are unlocked."
                    else "Free tier active. Upgrade to unlock locked episodes and encrypted offline listening.",
                    color = TextMuted
                )
                entitlement.currentPeriodEnd?.let {
                    Text("Current period ends: $it", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                }
            }
        }
        if (!entitlement.hasPremiumAccess) {
            Button(onClick = onOpenPaywall, modifier = Modifier.fillMaxWidth()) {
                Text(if (entitlement.trialEligible) "Start 7-Day Free Trial" else "Subscribe to All-Access")
            }
        }
        OutlinedButton(onClick = onRestorePurchases, modifier = Modifier.fillMaxWidth()) {
            Text("Restore Purchases")
        }
    }
}

@Composable
fun MiniPlayerBar(
    episode: EpisodeDto,
    isPlaying: Boolean,
    onTogglePlay: () -> Unit
) {
    Surface(
        color = SurfaceDark,
        tonalElevation = 6.dp,
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text(episode.title, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(episode.showTitle ?: "Playing now", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
            IconButton(onClick = onTogglePlay) {
                Icon(
                    imageVector = if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                    contentDescription = "Play or pause",
                    tint = AccentPurple
                )
            }
        }
    }
}

@Composable
fun PaywallDialog(
    trialEligible: Boolean,
    onStartSubscription: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (trialEligible) "Unlock with 7-Day Free Trial" else "All-Access Subscription") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("This episode is locked for subscribers.")
                Text("• Unlimited access to every locked show & episode")
                Text("• Encrypted offline downloads while subscribed")
                Text(
                    if (trialEligible) "• 7 days free, then \$4.99/month. Cancel anytime in Google Play."
                    else "• \$4.99/month auto-renewing. Cancel anytime in Google Play.",
                    color = TextMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        },
        confirmButton = {
            Button(onClick = onStartSubscription) {
                Text(if (trialEligible) "Start Free Trial" else "Subscribe Now")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Not now") }
        }
    )
}
