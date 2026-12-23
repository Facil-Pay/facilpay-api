import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Customer } from './customer.entity';
import { CustomerNote } from './entities/customer-note.entity';
import { CustomerWallet } from './entities/customer-wallet.entity';
import { CustomerSegment } from './entities/customer-segment.entity';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { CustomerPortalService } from './customer-portal.service';
import { CustomerSegmentsController } from './customer-segments.controller';
import { CustomerSegmentsService } from './customer-segments.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Customer,
      CustomerNote,
      CustomerWallet,
      CustomerSegment,
    ]),
    AuditLogsModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET'),
        signOptions: { expiresIn: '1h' },
      }),
      inject: [ConfigService],
    }),
    ConfigModule,
  ],
  controllers: [CustomersController, CustomerSegmentsController],
  providers: [CustomersService, CustomerPortalService, CustomerSegmentsService],
  exports: [CustomersService, CustomerSegmentsService],
})
export class CustomersModule {}