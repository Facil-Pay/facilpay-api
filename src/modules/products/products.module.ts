import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Product } from './product.entity';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { Plan } from './plan.entity';
import { PlansController } from './plans.controller';
import { PlansService } from './plans.service';

@Module({
  imports: [TypeOrmModule.forFeature([Product, Plan])],
  controllers: [ProductsController, PlansController],
  providers: [ProductsService, PlansService],
  exports: [ProductsService, PlansService, TypeOrmModule],
})
export class ProductsModule {}