import Homey from 'homey';

import type GeDishwasherApp from '../../app';
import { SmartHQAuthError } from '../../lib/auth';
import type { Appliance } from '../../lib/types';
import type DishwasherDevice from './device';

interface PairListDevice {
  name: string;
  data: { id: string };
}

export default class DishwasherDriver extends Homey.Driver {
  private cycleFinishedTrigger?: Homey.FlowCardTriggerDevice;

  override async onInit(): Promise<void> {
    this.log('DishwasherDriver init');
    this.cycleFinishedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_finished');

    this.homey.flow
      .getActionCard('dishwasher_start')
      .registerRunListener(async (args: { device: DishwasherDevice }) => {
        await args.device.startDishwasher();
      });

    this.homey.flow
      .getActionCard('dishwasher_cancel')
      .registerRunListener(async (args: { device: DishwasherDevice }) => {
        await args.device.cancelDishwasher();
      });

    this.homey.flow
      .getActionCard('dishwasher_set_cycle')
      .registerRunListener(async (args: { device: DishwasherDevice; cycle: string }) => {
        await args.device.setCycleSelection(args.cycle);
      });
  }

  /**
   * Fired by Device when its cycle state transitions from running to complete.
   */
  triggerCycleFinished(device: Homey.Device): void {
    if (!this.cycleFinishedTrigger) return;
    this.cycleFinishedTrigger.trigger(device).catch((err) => {
      this.error('Failed to trigger dishwasher_cycle_finished:', err);
    });
  }

  /**
   * Pair flow:
   *   - login view collects credentials (skipped if creds already saved at app level)
   *   - list_devices view returns dishwashers
   */
  override async onPair(session: Homey.Driver.PairSession): Promise<void> {
    const app = this.homey.app as GeDishwasherApp;

    session.setHandler('showView', async (view: string) => {
      if (view === 'login' && app.hasCredentials()) {
        // Already signed in — skip straight to device list
        await session.showView('list_devices');
      }
    });

    session.setHandler(
      'login',
      async (data: { username: string; password: string }): Promise<boolean> => {
        try {
          await app.setCredentials(data.username, data.password);
          return true;
        } catch (err) {
          if (err instanceof SmartHQAuthError) {
            if (err.kind === 'mfa') {
              throw new Error(
                'MFA enrollment required. Open the SmartHQ mobile app, clear any pending prompts, then try again.',
              );
            }
            throw new Error(err.message);
          }
          throw new Error(`SmartHQ login failed: ${(err as Error).message ?? err}`);
        }
      },
    );

    session.setHandler('list_devices', async (): Promise<PairListDevice[]> => {
      try {
        const dishwashers = await app.listDishwashers();
        if (dishwashers.length === 0) {
          throw new Error('No dishwashers found on this SmartHQ account.');
        }
        return dishwashers.map((a) => this.applianceToPairDevice(a));
      } catch (err) {
        // If listing failed because creds were just set but the client isn't
        // ready yet, swallow once and surface a friendly error.
        this.error('list_devices failed:', err);
        throw err;
      }
    });
  }

  private applianceToPairDevice(appliance: Appliance): PairListDevice {
    const friendly =
      appliance.nickname?.trim() ||
      [appliance.brand, appliance.model].filter(Boolean).join(' ').trim() ||
      'GE Dishwasher';
    return {
      name: friendly,
      data: { id: appliance.applianceId },
    };
  }
}

module.exports = DishwasherDriver;
