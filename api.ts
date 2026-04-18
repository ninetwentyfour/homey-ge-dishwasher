import type GeDishwasherApp from './app';

interface ApiArgs {
  homey: { app: GeDishwasherApp };
}

module.exports = {
  async signOut({ homey }: ApiArgs): Promise<{ ok: true }> {
    await homey.app.signOut();
    return { ok: true };
  },

  async simulateCycle({ homey }: ApiArgs): Promise<{ ok: true; message: string }> {
    const app = homey.app;
    app.simulateCycle();
    return { ok: true, message: 'Simulated 10-minute Normal cycle started. Watch logs.' };
  },

  async getStatus({ homey }: ApiArgs) {
    return homey.app.getStatus();
  },

  async resetEnergy({ homey }: ApiArgs): Promise<{ ok: true }> {
    await homey.app.resetEnergy();
    return { ok: true };
  },
};
