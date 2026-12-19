package com.soundwave.ott.billing

import android.app.Activity
import android.content.Context
import com.android.billingclient.api.*
import com.soundwave.ott.data.model.EntitlementDto
import com.soundwave.ott.data.model.VerifyPurchaseRequest
import com.soundwave.ott.data.remote.PodcastApi
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Manages Google Play Billing Library v7+ subscriptions with free-trial offers.
 * Always verifies purchase tokens with the backend before granting premium access.
 */
@Singleton
class BillingManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: PodcastApi
) : PurchasesUpdatedListener {

    private val scope = CoroutineScope(Dispatchers.IO)

    private val _entitlement = MutableStateFlow(EntitlementDto())
    val entitlement: StateFlow<EntitlementDto> = _entitlement.asStateFlow()

    private val _productDetails = MutableStateFlow<List<ProductDetails>>(emptyList())
    val productDetails: StateFlow<List<ProductDetails>> = _productDetails.asStateFlow()

    private val billingClient: BillingClient = BillingClient.newBuilder(context)
        .setListener(this)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .build()

    fun connect(onConnected: () -> Unit = {}) {
        if (billingClient.isReady) {
            onConnected()
            return
        }
        billingClient.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    querySubscriptionPlans()
                    restorePurchases()
                    onConnected()
                }
            }

            override fun onBillingServiceDisconnected() {
                // Retry with backoff on next paywall open or foreground resume
            }
        })
    }

    fun querySubscriptionPlans(productIds: List<String> = listOf("ott_all_access")) {
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                productIds.map { id ->
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(id)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                }
            )
            .build()

        billingClient.queryProductDetailsAsync(params) { result, details ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                _productDetails.value = details
            }
        }
    }

    /**
     * Launches Play Billing sheet preferring a free-trial offer token when eligible.
     */
    fun launchSubscription(
        activity: Activity,
        details: ProductDetails,
        preferFreeTrial: Boolean
    ): Boolean {
        val offers = details.subscriptionOfferDetails ?: return false
        val selectedOffer = if (preferFreeTrial) {
            offers.firstOrNull { offer ->
                offer.pricingPhases.pricingPhaseList.any { it.priceAmountMicros == 0L }
            } ?: offers.firstOrNull()
        } else {
            offers.firstOrNull { offer ->
                offer.pricingPhases.pricingPhaseList.none { it.priceAmountMicros == 0L }
            } ?: offers.firstOrNull()
        } ?: return false

        val flowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .setOfferToken(selectedOffer.offerToken)
                        .build()
                )
            )
            .build()

        val result = billingClient.launchBillingFlow(activity, flowParams)
        return result.responseCode == BillingClient.BillingResponseCode.OK
    }

    fun restorePurchases() {
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build()
        billingClient.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.forEach { verifyAndAcknowledge(it) }
            }
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        if (result.responseCode == BillingClient.BillingResponseCode.OK && purchases != null) {
            purchases.forEach { verifyAndAcknowledge(it) }
        }
    }

    private fun verifyAndAcknowledge(purchase: Purchase) {
        if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED) return
        scope.launch {
            runCatching {
                val verified = api.verifyPlayPurchase(
                    VerifyPurchaseRequest(
                        planId = "all_access_monthly",
                        purchaseToken = purchase.purchaseToken,
                        requestTrial = _entitlement.value.trialEligible
                    )
                )
                _entitlement.value = verified.entitlement

                if (!purchase.isAcknowledged) {
                    val ack = AcknowledgePurchaseParams.newBuilder()
                        .setPurchaseToken(purchase.purchaseToken)
                        .build()
                    billingClient.acknowledgePurchase(ack) { /* handled server-side */ }
                }
            }
        }
    }
}
