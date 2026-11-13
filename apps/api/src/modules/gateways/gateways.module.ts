import { Module } from "@nestjs/common";
import { ProvisioningModule } from "../provisioning/provisioning.module.js";
import { GatewaysController } from "./gateways.controller.js";
import { GatewaysService } from "./gateways.service.js";

@Module({
  imports: [ProvisioningModule],
  controllers: [GatewaysController],
  providers: [GatewaysService],
  exports: [GatewaysService],
})
export class GatewaysModule {}
