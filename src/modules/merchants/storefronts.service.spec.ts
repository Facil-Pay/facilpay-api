import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Storefront } from './entities/storefront.entity';
import { StorefrontsService } from './storefronts.service';

describe('StorefrontsService', () => {
  let service: StorefrontsService;
  let storefrontRepository: {
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    find: jest.Mock;
    findOneBy: jest.Mock;
  };
  let domainRepository: {
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    findOneBy: jest.Mock;
  };
  let dataSource: {
    query: jest.Mock;
    transaction: jest.Mock;
  };

  const defaultStorefront = {
    id: 'default-id',
    merchantId: 'merchant-1',
    name: 'Default',
    isDefault: true,
    displayName: 'Main Brand',
    logo: null,
    primaryColor: '#1a1a2e',
    supportEmail: null,
    supportUrl: null,
  } as Storefront;

  beforeEach(() => {
    storefrontRepository = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ id: 'store-1', ...value })),
      remove: jest.fn(),
      find: jest.fn(),
      findOneBy: jest.fn(async ({ isDefault }) =>
        isDefault ? defaultStorefront : null,
      ),
    };
    domainRepository = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => value),
      remove: jest.fn(),
      findOneBy: jest.fn().mockResolvedValue(null),
    };
    dataSource = {
      query: jest.fn(),
      transaction: jest.fn(async (work) =>
        work({ query: jest.fn(), delete: jest.fn() }),
      ),
    };
    service = new StorefrontsService(
      storefrontRepository as never,
      domainRepository as never,
      dataSource as never,
    );
  });

  it('creates a storefront scoped to its merchant with a verified-domain challenge', async () => {
    const domain = {
      id: 'domain-1',
      merchantId: 'merchant-1',
      storefrontId: 'store-1',
      domain: 'pay.second.example',
      verificationToken: 'verification-token',
      verified: false,
    };
    domainRepository.findOneBy
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(domain);

    const result = await service.create('merchant-1', {
      name: 'Second Brand',
      displayName: 'Second',
      customDomain: 'pay.second.example',
    });

    expect(storefrontRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        merchantId: 'merchant-1',
        name: 'Second Brand',
        isDefault: false,
      }),
    );
    expect(domainRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        merchantId: 'merchant-1',
        storefrontId: 'store-1',
        domain: 'pay.second.example',
        verified: false,
      }),
    );
    expect(result.domainVerificationRecord).toMatchObject({
      type: 'TXT',
      name: '_stellarpay-verification.pay.second.example',
    });
  });

  it('does not allow a merchant to select another merchant storefront', async () => {
    storefrontRepository.findOneBy.mockResolvedValue(null);

    await expect(
      service.resolveStorefrontId('merchant-1', 'foreign-store'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not delete the default storefront', async () => {
    storefrontRepository.findOneBy.mockResolvedValue(defaultStorefront);

    await expect(
      service.remove('merchant-1', 'default-id'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('moves associated records to the default storefront before deletion', async () => {
    storefrontRepository.findOneBy
      .mockResolvedValueOnce({ ...defaultStorefront, id: 'store-2', isDefault: false })
      .mockResolvedValueOnce(defaultStorefront);

    await service.remove('merchant-1', 'store-2');

    expect(dataSource.transaction).toHaveBeenCalled();
    expect(storefrontRepository.findOneBy).toHaveBeenCalledWith({
      id: 'store-2',
      merchantId: 'merchant-1',
    });
  });
});
