import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as StellarSdk from '@stellar/stellar-sdk';
import { AppLogger } from '../logger/logger.service';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { Sep10Service } from './sep10.service';

const SERVER_SECRET = StellarSdk.Keypair.random().secret();
const SERVER_PUBLIC = StellarSdk.Keypair.fromSecret(SERVER_SECRET).publicKey();
const CLIENT = StellarSdk.Keypair.random();
const HOME_DOMAIN = 'sep10.test.local';
const TESTNET = StellarSdk.Networks.TESTNET;

type ConfigValues = Record<string, string>;

function createConfig(overrides: ConfigValues = {}): ConfigValues {
  return {
    STELLAR_NETWORK: 'TESTNET',
    STELLAR_SOURCE_SECRET: SERVER_SECRET,
    SEP10_HOME_DOMAIN: HOME_DOMAIN,
    SEP10_CHALLENGE_TIMEOUT_SECONDS: '900',
    ...overrides,
  };
}

function createService(values: ConfigValues = createConfig()) {
  // The config object is shared with the service so tests can change it mid-flow.
  const configService = {
    get: jest.fn((key: string, fallback?: string) => values[key] ?? fallback),
  } as unknown as ConfigService;
  const jwtService = { verifyAsync: jest.fn() } as unknown as JwtService;
  const usersService = {
    findByEmail: jest.fn().mockResolvedValue({ id: 'user-1', email: 'x' }),
    create: jest.fn().mockResolvedValue({ id: 'user-1' }),
  };
  const authService = {
    completeOAuthLogin: jest.fn().mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      user: { id: 'user-1' },
    }),
  };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const appLogger = { child: jest.fn(() => logger) } as unknown as AppLogger;

  const service = new Sep10Service(
    configService,
    jwtService,
    usersService as unknown as UsersService,
    authService as unknown as AuthService,
    appLogger,
  );
  return { service, usersService, authService };
}

async function buildChallenge(
  service: Sep10Service,
  account = CLIENT.publicKey(),
) {
  return service.buildChallenge(account);
}

function clientSign(xdr: string, networkPassphrase = TESTNET): string {
  const tx = StellarSdk.TransactionBuilder.fromXDR(
    xdr,
    networkPassphrase,
  ) as StellarSdk.Transaction;
  tx.sign(CLIENT);
  return tx.toEnvelope().toXDR('base64');
}

function parse(
  xdr: string,
  networkPassphrase = TESTNET,
): StellarSdk.Transaction {
  return StellarSdk.TransactionBuilder.fromXDR(
    xdr,
    networkPassphrase,
  ) as StellarSdk.Transaction;
}

describe('Sep10Service', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('buildChallenge', () => {
    it('sets the server as source and the client as manageData operation source', async () => {
      const { service } = createService();
      const result = await buildChallenge(service);
      const tx = parse(result.transaction);

      expect(tx.source).toBe(SERVER_PUBLIC);
      expect(tx.operations).toHaveLength(1);
      expect(tx.operations[0].source).toBe(CLIENT.publicKey());
    });

    it('uses the configured home domain in the manageData name and value', async () => {
      const { service } = createService();
      const result = await buildChallenge(service);
      const tx = parse(result.transaction);
      const op = tx.operations[0] as StellarSdk.Operation.ManageData;

      expect(result.homeDomain).toBe(HOME_DOMAIN);
      expect(op.name).toBe(`${HOME_DOMAIN} auth`);
      expect(Buffer.from(op.value as Buffer).toString('utf8')).toMatch(
        /^[A-Za-z0-9+/]{64}$/,
      );
    });

    it('sets time bounds from now minus 60s to now plus the configured timeout', async () => {
      const nowMs = 1_800_000_000_000;
      jest.spyOn(Date, 'now').mockReturnValue(nowMs);
      const { service } = createService();
      const result = await buildChallenge(service);
      const tx = parse(result.transaction);
      const nowSeconds = Math.floor(nowMs / 1000);

      expect(Number(tx.timeBounds?.minTime)).toBe(nowSeconds - 60);
      expect(Number(tx.timeBounds?.maxTime)).toBe(nowSeconds + 900);
      expect(result.expiresAt).toBe(new Date(nowMs + 900 * 1000).toISOString());
    });

    it('uses a fresh nonce for each challenge and mirrors it in the memo', async () => {
      const { service } = createService();
      const first = parse((await buildChallenge(service)).transaction);
      const second = parse((await buildChallenge(service)).transaction);

      const firstValue = Buffer.from(
        (first.operations[0] as StellarSdk.Operation.ManageData)
          .value as Buffer,
      ).toString('utf8');
      const secondValue = Buffer.from(
        (second.operations[0] as StellarSdk.Operation.ManageData)
          .value as Buffer,
      ).toString('utf8');
      const firstNonce = firstValue;
      const secondNonce = secondValue;

      expect(firstNonce).not.toBe(secondNonce);
      expect(first.memo.value?.toString()).toBe(firstNonce.slice(0, 28));
      expect(second.memo.value?.toString()).toBe(secondNonce.slice(0, 28));
    });

    it('rejects an invalid Stellar account', async () => {
      const { service } = createService();
      await expect(service.buildChallenge('not-a-key')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects a homeDomain that does not match the server', async () => {
      const { service } = createService();
      await expect(
        service.buildChallenge(CLIENT.publicKey(), 'other.example'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('verifyChallengeAndLogin', () => {
    it('accepts a valid client signature and returns tokens', async () => {
      const { service, usersService, authService } = createService();
      const { transaction } = await buildChallenge(service);
      const signed = clientSign(transaction);

      const result = await service.verifyChallengeAndLogin(
        signed,
        '127.0.0.1',
        'jest',
      );

      expect(result).toEqual({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        user: { id: 'user-1' },
        stellarAccount: CLIENT.publicKey(),
      });
      expect(usersService.findByEmail).toHaveBeenCalledWith(
        `${CLIENT.publicKey().toLowerCase()}@stellar.sep10.local`,
      );
      expect(authService.completeOAuthLogin).toHaveBeenCalledWith(
        'user-1',
        '127.0.0.1',
        'jest',
      );
    });

    it('rejects an expired challenge', async () => {
      const start = 1_800_000_000_000;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(start);
      const { service } = createService();
      const { transaction } = await buildChallenge(service);
      const signed = clientSign(transaction);

      nowSpy.mockReturnValue(start + 900 * 1000 + 1);

      await expect(
        service.verifyChallengeAndLogin(signed),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a challenge verified against a different network passphrase', async () => {
      const config = createConfig();
      const { service, authService } = createService(config);
      const { transaction } = await buildChallenge(service);
      const signedForTestnet = clientSign(transaction, TESTNET);

      config.STELLAR_NETWORK = 'PUBLIC';

      await expect(
        service.verifyChallengeAndLogin(signedForTestnet),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authService.completeOAuthLogin).not.toHaveBeenCalled();
    });

    it('rejects a challenge without a client signature', async () => {
      const { service } = createService();
      const { transaction } = await buildChallenge(service);

      await expect(
        service.verifyChallengeAndLogin(transaction),
      ).rejects.toThrow('SEP-10 challenge is missing the client signature');
    });

    it('rejects a replayed challenge', async () => {
      const { service, authService } = createService();
      const { transaction } = await buildChallenge(service);
      const signed = clientSign(transaction);

      await service.verifyChallengeAndLogin(signed);
      await expect(service.verifyChallengeAndLogin(signed)).rejects.toThrow(
        'Unknown or already-used SEP-10 challenge (replay protected)',
      );
      expect(authService.completeOAuthLogin).toHaveBeenCalledTimes(1);
    });

    it('rejects a challenge the server never issued', async () => {
      const { service } = createService();
      const otherServer = createService(
        createConfig({
          STELLAR_SOURCE_SECRET: StellarSdk.Keypair.random().secret(),
        }),
      ).service;
      const { transaction } = await buildChallenge(otherServer);
      const signed = clientSign(transaction);

      await expect(service.verifyChallengeAndLogin(signed)).rejects.toThrow(
        'Unknown or already-used SEP-10 challenge (replay protected)',
      );
    });
  });
});
