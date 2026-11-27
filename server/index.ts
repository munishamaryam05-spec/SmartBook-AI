import { getCapabilities, loadConfig } from './config';
import { DemoBookingRepository } from './repositories/demoRepository';
import { SupabaseBookingRepository } from './repositories/supabaseRepository';
import type { BookingRepository } from './repositories/types';
import { createApp } from './app';

async function startServer() {
  const config = loadConfig();
  const capabilities = getCapabilities(config);

  let activeStorageMode: 'supabase' | 'demo' = capabilities.storageMode;
  let repo: BookingRepository =
    capabilities.storageMode === 'supabase'
      ? new SupabaseBookingRepository(config.supabaseUrl, config.supabaseServiceRoleKey)
      : new DemoBookingRepository();

  if (capabilities.storageMode === 'supabase') {
    try {
      await repo.listServices();
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Supabase schema unavailable';
      console.warn(
        `[SmartBook AI] Supabase startup check failed (${reason}). Falling back to local DemoBookingRepository until Supabase SQL migrations are applied.`
      );
      repo = new DemoBookingRepository();
      activeStorageMode = 'demo';
    }
  }

  const app = createApp(config, repo);

  app.listen(config.port, () => {
    console.log(
      `[SmartBook AI API] http://localhost:${config.port} | Storage: ${activeStorageMode} | AI: ${capabilities.aiProvider} (${capabilities.aiMode})`
    );
  });
}

startServer().catch((err) => {
  console.error('[SmartBook AI API] Fatal startup error:', err);
  process.exit(1);
});
