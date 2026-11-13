import { Module } from "@nestjs/common";
import { PjsipProvisioningService } from "./pjsip-provisioning.service.js";

@Module({
  providers: [PjsipProvisioningService],
  exports: [PjsipProvisioningService],
})
export class ProvisioningModule {}
