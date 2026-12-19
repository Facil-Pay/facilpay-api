import { isUUID } from 'class-validator';
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MerchantMember, TeamRole } from '../team/entities/merchant-member.entity';

@Injectable()
export class InvoiceAccessGuard implements CanActivate {
  constructor(private readonly dataSource: DataSource) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const merchantId = req.headers['x-merchant-id'] ?? req.user.id;
    if (typeof merchantId !== 'string' || !isUUID(merchantId)) throw new ForbiddenException();
    if (merchantId !== req.user.id) {
      const member = await this.dataSource.getRepository(MerchantMember).findOneBy({ merchantId, userId: req.user.id });
      if (!member) throw new ForbiddenException('Not a member of this merchant');
      if (req.method !== 'GET' && ![TeamRole.ADMIN, TeamRole.DEVELOPER].includes(member.role)) {
        throw new ForbiddenException('This team role cannot modify invoices');
      }
    }
    req.invoiceMerchantId = merchantId;
    return true;
  }
}
