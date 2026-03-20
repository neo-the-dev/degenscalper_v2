/**
 * Generates the Polymarket slug for 5-Minute Crypto Markets.
 * Example: btc-updown-5m-1772667900
 */
function get5MinuteMarketSlug(asset, targetDate = new Date()) {
    // 1. Convert current time to seconds
    const nowSeconds = Math.floor(targetDate.getTime() / 1000);
    
    // 2. Define our interval (5 minutes)
    const intervalSeconds = 5 * 60; // 300 seconds
    
    // 3. Round down to the nearest 5-minute block
    const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
    
    // 4. Build and return the slug
    return `${asset.toLowerCase()}-updown-5m-${timestamp}`;
}

// --- Test / Usage ---
// Using the exact timestamp from your example to prove it matches:
// 1772667900 is equivalent to Feb 25, 2026, 23:45:00 UTC
const testDate5m = new Date(1772667900 * 1000 + 50000); // Adding 50 seconds to simulate being inside the block
console.log("5M Slug:", get5MinuteMarketSlug('btc', testDate5m)); 
// Output: btc-updown-5m-1772667900