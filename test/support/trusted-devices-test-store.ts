import { randomUUID } from 'crypto';
import { TrustedDevice } from '../../src/modules/auth/entities/trusted-device.entity';
import { TrustedDevicesService } from '../../src/modules/auth/trusted-devices.service';
import { MerchantMember } from '../../src/modules/team/entities/merchant-member.entity';
import { MerchantSettings } from '../../src/modules/merchants/entities/merchant-settings.entity';
import { User } from '../../src/modules/users/user.entity';

// Unit/HTTP test store only: an in-memory stand-in for the tables TrustedDevicesService touches.
export function trustedDevicesTestStore(secret = 'test-trusted-device-secret') {
  const devices: TrustedDevice[] = [];
  const users: Partial<User>[] = [];
  const members: Partial<MerchantMember>[] = [];
  const settings: Partial<MerchantSettings>[] = [];

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      if (value && typeof value === 'object' && value._type === 'in') return value._value.includes(row[key]);
      return row[key] === value;
    });

  const deviceRepo: any = {
    create: (value: Partial<TrustedDevice>) => ({ ...value }),
    save: async (value: TrustedDevice) => {
      if (!value.id) Object.assign(value, { id: randomUUID(), createdAt: new Date() });
      const index = devices.findIndex((row) => row.id === value.id);
      if (index < 0) devices.push(value); else devices[index] = value;
      return value;
    },
    findOneBy: async (where: any) => devices.find((row) => matches(row, where)) ?? null,
    find: async ({ where }: any) =>
      devices.filter((row) => matches(row, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    delete: async (where: any) => {
      const before = devices.length;
      for (let i = devices.length - 1; i >= 0; i -= 1) if (matches(devices[i], where)) devices.splice(i, 1);
      return { affected: before - devices.length };
    },
  };

  const dataSource: any = {
    getRepository: (entity: unknown) => {
      if (entity === MerchantMember) return { findBy: async (where: any) => members.filter((row) => matches(row, where)) };
      if (entity === MerchantSettings) return { existsBy: async (where: any) => settings.some((row) => matches(row, where)) };
      if (entity === User) return { findOneBy: async (where: any) => users.find((row) => matches(row, where)) ?? null };
      return { findBy: async () => [], existsBy: async () => false, findOneBy: async () => null };
    },
  };

  const config: any = { get: (key: string) => (key === 'TRUSTED_DEVICE_SECRET' ? secret : undefined) };
  const service = new TrustedDevicesService(deviceRepo, dataSource, config);
  return { service, devices, users, members, settings, dataSource, deviceRepo };
}
