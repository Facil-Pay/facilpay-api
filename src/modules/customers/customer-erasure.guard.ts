import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

@Injectable()
export class CustomerErasureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const scopes = request.apiKey?.scopes ?? request.user?.scopes;
    const authorized = Array.isArray(scopes)
      ? scopes.includes('customers:admin')
      : request.user?.roles?.includes('ADMIN');
    if (!authorized) throw new ForbiddenException('Customer erasure requires customers:admin permission');
    return true;
  }
}
