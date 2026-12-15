BEGIN;

CREATE TABLE "ProcessedProviderEvent" (
    "id" UUID NOT NULL PRIMARY KEY,
    "workspaceId" UUID NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "callId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProcessedProviderEvent_callId_workspaceId_fkey"
        FOREIGN KEY ("callId", "workspaceId") REFERENCES "Call"("id", "workspaceId")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ProcessedProviderEvent_workspaceId_providerEventId_key"
    ON "ProcessedProviderEvent"("workspaceId", "providerEventId");

CREATE INDEX "ProcessedProviderEvent_callId_workspaceId_idx"
    ON "ProcessedProviderEvent"("callId", "workspaceId");

INSERT INTO "ProcessedProviderEvent" ("id", "workspaceId", "providerEventId", "callId", "createdAt")
SELECT gen_random_uuid(), "workspaceId", "providerEventId", "id", "createdAt" FROM "Call";

COMMIT;
