import {
  Controller,
  ForbiddenException,
  Get,
  INestApplication,
  Param,
  UseGuards,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ApiOperation, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Deprecated } from '../src/common/decorators/deprecated.decorator';
import { DeprecationInterceptor } from '../src/modules/deprecations/deprecation.interceptor';
import { DeprecationsService } from '../src/modules/deprecations/deprecations.service';

const notice = {
  since: '2026-12-01',
  sunset: '2027-06-30T23:59:59Z',
  link: 'https://docs.example.com/migrate',
};

class FakeAuth {
  canActivate(context: any) {
    context.switchToHttp().getRequest().apiKey = {
      id: 'key-1',
      userId: 'merchant-1',
    };
    return true;
  }
}

@Controller('v1/things')
@UseGuards(FakeAuth)
class ThingsController {
  @Get('old/:id')
  @Deprecated(notice)
  @ApiOperation({ summary: 'Old thing' })
  old(@Param('id') id: string) {
    if (id === 'bad') throw new ForbiddenException();
    return { id };
  }

  @Get('new')
  current() {
    return {};
  }
}

describe('Deprecated endpoints (e2e)', () => {
  let app: INestApplication;
  const recordCall = jest.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ThingsController],
      providers: [
        { provide: DeprecationsService, useValue: { recordCall } },
        { provide: APP_INTERCEPTOR, useClass: DeprecationInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => recordCall.mockReset().mockResolvedValue(undefined));
  afterAll(() => app.close());

  it('sends the headers on success and error responses and records the API key', async () => {
    for (const [id, status] of [
      ['1', 200],
      ['bad', 403],
    ] as const) {
      const response = await request(app.getHttpServer())
        .get(`/v1/things/old/${id}`)
        .expect(status);
      expect(response.headers.deprecation).toBe('@1796083200');
      expect(response.headers.sunset).toBe('Wed, 30 Jun 2027 23:59:59 GMT');
      expect(response.headers.link).toContain(
        '<https://docs.example.com/migrate>; rel="deprecation"',
      );
    }
    expect(recordCall).toHaveBeenCalledWith(
      expect.objectContaining({
        merchantId: 'merchant-1',
        apiKeyId: 'key-1',
        method: 'GET',
        route: '/v1/things/old/:id',
      }),
    );
  });

  it('leaves other endpoints alone', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/things/new')
      .expect(200);
    expect(response.headers.deprecation).toBeUndefined();
    expect(recordCall).not.toHaveBeenCalled();
  });

  it('does not fail the request when usage cannot be recorded', async () => {
    recordCall.mockRejectedValue(new Error('db down'));
    await request(app.getHttpServer()).get('/v1/things/old/1').expect(200);
  });

  it('marks the operation deprecated in Swagger', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    expect(document.paths['/v1/things/old/{id}'].get).toMatchObject({
      deprecated: true,
      summary: 'Old thing',
    });
    expect(document.paths['/v1/things/new'].get?.deprecated).toBeUndefined();
  });
});
