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
  private cycleStartedTrigger?: Homey.FlowCardTriggerDevice;
  private doorOpenedTrigger?: Homey.FlowCardTriggerDevice;
  private doorClosedTrigger?: Homey.FlowCardTriggerDevice;
  private errorTrigger?: Homey.FlowCardTriggerDevice;
  private podsLowTrigger?: Homey.FlowCardTriggerDevice;
  private maintenanceReminderTrigger?: Homey.FlowCardTriggerDevice;

  override async onInit(): Promise<void> {
    this.log('DishwasherDriver init');

    // Triggers
    this.cycleFinishedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_finished');
    this.cycleStartedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_cycle_started');
    this.doorOpenedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_door_opened');
    this.doorClosedTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_door_closed');
    this.errorTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_error');
    this.podsLowTrigger = this.homey.flow.getDeviceTriggerCard('dishwasher_pods_low');
    this.maintenanceReminderTrigger = this.homey.flow.getDeviceTriggerCard(
      'dishwasher_maintenance_reminder',
    );

    // Actions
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

    // Conditions
    this.homey.flow
      .getConditionCard('dishwasher_is_running')
      .registerRunListener(async (args: { device: DishwasherDevice }) => {
        return args.device.isRunning();
      });

    this.homey.flow
      .getConditionCard('dishwasher_door_open')
      .registerRunListener(async (args: { device: DishwasherDevice }) => {
        return args.device.isDoorOpen();
      });
  }

  // ─── Trigger helpers (called from Device) ─────────────────────────────

  triggerCycleFinished(device: Homey.Device): void {
    this.fireTrigger(this.cycleFinishedTrigger, device, 'dishwasher_cycle_finished');
  }

  triggerCycleStarted(device: Homey.Device): void {
    this.fireTrigger(this.cycleStartedTrigger, device, 'dishwasher_cycle_started');
  }

  triggerDoorOpened(device: Homey.Device): void {
    this.fireTrigger(this.doorOpenedTrigger, device, 'dishwasher_door_opened');
  }

  triggerDoorClosed(device: Homey.Device): void {
    this.fireTrigger(this.doorClosedTrigger, device, 'dishwasher_door_closed');
  }

  triggerError(device: Homey.Device): void {
    this.fireTrigger(this.errorTrigger, device, 'dishwasher_error');
  }

  triggerPodsLow(device: Homey.Device, pods: number): void {
    if (!this.podsLowTrigger) return;
    this.podsLowTrigger.trigger(device, { pods }).catch((err) => {
      this.error('Failed to trigger dishwasher_pods_low:', err);
    });
  }

  triggerMaintenanceReminder(device: Homey.Device): void {
    this.fireTrigger(this.maintenanceReminderTrigger, device, 'dishwasher_maintenance_reminder');
  }

  private fireTrigger(
    card: Homey.FlowCardTriggerDevice | undefined,
    device: Homey.Device,
    name: string,
  ): void {
    if (!card) return;
    card.trigger(device).catch((err) => {
      this.error(`Failed to trigger ${name}:`, err);
    });
  }

  // ─── Pairing ──────────────────────────────────────────────────────────

  override async onPair(session: Homey.Driver.PairSession): Promise<void> {
    const app = this.homey.app as GeDishwasherApp;

    session.setHandler('showView', async (view: string) => {
      if (view === 'login' && app.hasCredentials()) {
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
          const msg =
            err instanceof SmartHQAuthError
              ? err.kind === 'mfa'
                ? 'MFA enrollment required. Open the SmartHQ mobile app, clear any pending prompts, then try again.'
                : err.message
              : `SmartHQ login failed: ${(err as Error).message ?? err}`;
          throw new Error(msg);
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
