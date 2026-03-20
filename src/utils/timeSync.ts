class TimeSyncService {
  private timeOffset: number = 0;
  private isSynced: boolean = false;
  private syncPromise: Promise<void> | null = null;

  async syncWithPolymarket(): Promise<void> {
    if (this.syncPromise) {
      return this.syncPromise;
    }

    this.syncPromise = this.performSync();
    return this.syncPromise;
  }

  private async performSync(): Promise<void> {
    try {
      const localTimeBefore = Date.now();

      const response = await fetch('https://worldtimeapi.org/api/timezone/America/New_York', {
        cache: 'no-store'
      });

      const localTimeAfter = Date.now();
      const roundTripTime = localTimeAfter - localTimeBefore;

      if (response.ok) {
        const data = await response.json();
        const serverTime = data.unixtime * 1000;

        const estimatedServerTime = serverTime + (roundTripTime / 2);
        this.timeOffset = estimatedServerTime - localTimeAfter;

        const etDate = new Date(estimatedServerTime);
        const etString = etDate.toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false });

        console.log(`🕐 Time synchronized`);
        console.log(`   Current ET: ${etString}`);
        console.log(`   Server UTC: ${new Date(serverTime).toISOString()}`);
        console.log(`   Local UTC: ${new Date(localTimeAfter).toISOString()}`);
        console.log(`   Offset: ${this.timeOffset}ms`);

        this.isSynced = true;
      } else {
        const dateHeader = response.headers.get('date');
        if (dateHeader) {
          const serverTime = new Date(dateHeader).getTime();
          const estimatedServerTime = serverTime + (roundTripTime / 2);
          this.timeOffset = estimatedServerTime - localTimeAfter;

          console.log(`⏰ Time sync (via header):`);
          console.log(`   Offset: ${this.timeOffset}ms`);

          this.isSynced = true;
        } else {
          console.warn('⚠️ Could not sync time with ET, using local time');
          this.timeOffset = 0;
          this.isSynced = false;
        }
      }
    } catch (error) {
      console.error('❌ Time sync failed:', error);
      console.warn('⚠️ Falling back to local time');
      this.timeOffset = 0;
      this.isSynced = false;
    } finally {
      this.syncPromise = null;
    }
  }

  getSyncedTime(): number {
    return Date.now() + this.timeOffset;
  }

  getTimeOffset(): number {
    return this.timeOffset;
  }

  isTimeSynced(): boolean {
    return this.isSynced;
  }

  getSyncedDate(): Date {
    return new Date(this.getSyncedTime());
  }
}

export const timeSync = new TimeSyncService();
