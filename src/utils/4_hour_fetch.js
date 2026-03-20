/**
 * Generates the Polymarket slug for 4-Hour Crypto Markets.
 * Example: sol-updown-4h-1772658000
 */
function get4HourMarketSlug(asset, targetDate = new Date()) {
    // 1. Convert current time to seconds
    const nowSeconds = Math.floor(targetDate.getTime() / 1000);
    
    // 2. Define our intervals and offsets
    const intervalSeconds = 4 * 60 * 60; // 14,400 seconds (4 hours)
    const offsetSeconds = 3600;          // 3,600 seconds (1 hour offset)
    
    // 3. Subtract the offset BEFORE rounding down, then add it back
    const baseTime = nowSeconds - offsetSeconds;
    const roundedTime = Math.floor(baseTime / intervalSeconds) * intervalSeconds;
    const timestamp = roundedTime + offsetSeconds;
    
    // 4. Build and return the slug
    return `${asset.toLowerCase()}-updown-4h-${timestamp}`;
}

// --- Test / Usage ---
// Using the exact timestamp from your example to prove it matches:
// 1772658000 is equivalent to Feb 25, 2026, 21:00:00 UTC
const testDate4h = new Date(1772658000 * 1000 + 10000); // Adding 10 seconds to simulate being inside the block
console.log("4H Slug:", get4HourMarketSlug('sol', testDate4h)); 
// Output: sol-updown-4h-1772658000