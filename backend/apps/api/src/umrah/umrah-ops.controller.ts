import { Body, Controller, Get, Header, Headers, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { JwtAuthGuard } from "../auth/jwt.guard";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { AuthUser } from "../auth/auth.types";
import { UmrahOpsService } from "./umrah-ops.service";

@Controller("v1/umrah")
@UseGuards(JwtAuthGuard, PermissionGuard)
export class UmrahOpsController {
  constructor(private umrah: UmrahOpsService) {}

  @Post("package-vouchers")
  @RequirePermission("umrah.create")
  packageVoucher(@Body() body: unknown, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") key?: string) {
    return this.umrah.packageVoucher(req.user, body, key);
  }

  @Get("package-vouchers/submission/:key")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("umrah.create")
  packageSubmission(@Param("key") key: string, @Req() req: Request & { user: AuthUser }) {
    return this.umrah.packageSubmission(req.user, key);
  }

  @Get("dashboards")
  @RequirePermission("umrah.view")
  dashboards(@Req() req: Request & { user: AuthUser }) {
    return this.umrah.dashboards(req.user);
  }

  @Post("package-vouchers/:id/component-links")
  @RequirePermission("umrah.edit")
  packageComponentLink(@Param("id") id: string, @Body() body: unknown, @Req() req: Request & { user: AuthUser }) {
    return this.umrah.packageComponentLink(req.user, id, body);
  }

  @Get("package-vouchers/:id/component-links")
  @Header("Cache-Control", "private, no-store")
  @RequirePermission("umrah.view")
  packageComponentLinks(@Param("id") id: string, @Req() req: Request & { user: AuthUser }) {
    return this.umrah.packageComponentLinks(req.user, id);
  }

  @Post()
  @RequirePermission("umrah.create")
  save(@Body() body: Record<string, unknown>, @Req() req: Request & { user: AuthUser }, @Headers("idempotency-key") requestKey?: string) {
    return this.umrah.save(req.user, body, req.ip, requestKey);
  }

  @Post(":id/lifecycle")
  @RequirePermission("umrah.edit")
  lifecycle(@Param("id") id: string, @Body() body: { step: string }, @Req() req: Request & { user: AuthUser }) {
    return this.umrah.lifecycle(req.user, id, body.step, req.ip);
  }

  @Post(":id/iata")
  @RequirePermission("umrah.edit")
  iata(@Param("id") id: string, @Body() body: { iataCode: string }, @Req() req: Request & { user: AuthUser }) {
    return this.umrah.lockIata(req.user, id, body.iataCode, req.ip);
  }
}
