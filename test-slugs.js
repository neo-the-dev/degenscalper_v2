// Quick test to find what slugs actually exist
async function testSlugs() {
    const assets = ['btc', 'eth', 'sol', 'xrp'];

    console.log('\n=== Testing 5m ===');
    const safeTime5m = Math.floor((Date.now() - 60000) / 1000);
    const timestamp5m = Math.floor(safeTime5m / 300) * 300;
    console.log('Current 5m timestamp:', timestamp5m);

    for (const asset of assets) {
        const slug = `${asset}-updown-5m-${timestamp5m}`;
        try {
            const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${slug}`);
            const data = await res.json();
            if (data && data.length > 0 && data[0].markets?.length > 0) {
                console.log(`✅ ${slug}`);
            } else {
                console.log(`❌ ${slug}`);
            }
        } catch (e) {
            console.log(`❌ ${slug} - Error:`, e.message);
        }
    }

    console.log('\n=== Testing 15m ===');
    const safeTime15m = Math.floor((Date.now() - 60000) / 1000);
    const timestamp15m = Math.floor(safeTime15m / 900) * 900;
    console.log('Current 15m timestamp:', timestamp15m);

    for (const asset of assets) {
        const slug = `${asset}-updown-15m-${timestamp15m}`;
        try {
            const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${slug}`);
            const data = await res.json();
            if (data && data.length > 0 && data[0].markets?.length > 0) {
                console.log(`✅ ${slug}`);
            } else {
                console.log(`❌ ${slug}`);
            }
        } catch (e) {
            console.log(`❌ ${slug} - Error:`, e.message);
        }
    }

    console.log('\n=== Testing 1h ===');
    const safeDate = new Date(Date.now() - 60000);
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        hour12: true
    });

    const parts = formatter.formatToParts(safeDate);
    let month = '', day = '', hour = '', ampm = '';
    for (const p of parts) {
        if (p.type === 'month') month = p.value.toLowerCase();
        if (p.type === 'day') day = p.value;
        if (p.type === 'hour') hour = parseInt(p.value, 10);
        if (p.type === 'dayPeriod') ampm = p.value.toLowerCase();
    }

    console.log(`Current 1h: ${month} ${day}, ${hour}${ampm}`);

    const fullAssets = ['bitcoin', 'ethereum', 'solana', 'xrp'];
    for (const asset of fullAssets) {
        const slug = `${asset}-up-or-down-${month}-${day}-${hour}${ampm}-et`;
        try {
            const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${slug}`);
            const data = await res.json();
            if (data && data.length > 0 && data[0].markets?.length > 0) {
                console.log(`✅ ${slug}`);
            } else {
                console.log(`❌ ${slug}`);
            }
        } catch (e) {
            console.log(`❌ ${slug} - Error:`, e.message);
        }
    }

    console.log('\n=== Testing 4h ===');
    const safeTime4h = Math.floor((Date.now() - 60000) / 1000);
    const baseTime4h = safeTime4h - 3600;
    const timestamp4h = (Math.floor(baseTime4h / 14400) * 14400) + 3600;
    console.log('Current 4h timestamp:', timestamp4h);

    for (const asset of assets) {
        const slug = `${asset}-updown-4h-${timestamp4h}`;
        try {
            const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${slug}`);
            const data = await res.json();
            if (data && data.length > 0 && data[0].markets?.length > 0) {
                console.log(`✅ ${slug}`);
            } else {
                console.log(`❌ ${slug}`);
            }
        } catch (e) {
            console.log(`❌ ${slug} - Error:`, e.message);
        }
    }
}

testSlugs();
