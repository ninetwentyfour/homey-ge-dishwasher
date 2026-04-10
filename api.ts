import type GeDishwasherApp from './app';

interface ApiArgs {
  homey: { app: GeDishwasherApp };
}

module.exports = {
  async signOut({ homey }: ApiArgs): Promise<{ ok: true }> {
    await homey.app.signOut();
    return { ok: true };
  },
};
