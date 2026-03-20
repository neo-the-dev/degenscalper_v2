function getPolymarketSlug(asset, intervalMinutes) {
    // 1. Get current time in seconds
    const nowSeconds = Math.floor(Date.now() / 1000);
    
    // 2. Convert interval to seconds (e.g., 15 mins = 900 seconds)
    const intervalSeconds = intervalMinutes * 60;
    
    // 3. Round down to the nearest block
    const timestamp = Math.floor(nowSeconds / intervalSeconds) * intervalSeconds;
    
    // 4. (Optional) If Polymarket uses the EXPIRATION time in the slug instead of START time, 
    // you just add the intervalSeconds to the timestamp:
    // const expirationTimestamp = timestamp + intervalSeconds; 
    
    // 5. Build and return the slug
    return `${asset.toLowerCase()}-updown-${intervalMinutes}m-${timestamp}`;
}

// Usage:
const btc15mSlug = getPolymarketSlug('btc', 15);
console.log(btc15mSlug); 
// Output: btc-updown-15m-1768824000 (or whatever the current block is)

// Now fetch it:
// fetch(`https://gamma-api.polymarket.com/events?slug=${btc15mSlug}`)