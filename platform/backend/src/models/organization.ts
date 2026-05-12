import { DEFAULT_THEME_ID, type OrganizationCustomFont } from "@shared";
import { and, eq, sql } from "drizzle-orm";
import { CacheKey, cacheManager } from "@/cache-manager";
import db, { schema } from "@/database";
import logger from "@/logging";
import type {
  AppearanceSettings,
  Organization,
  OrganizationLimitCleanupInterval,
} from "@/types";

class OrganizationModel {
  /**
   * Get the first organization in the database (fallback for various operations)
   */
  static async getFirst(): Promise<Organization | null> {
    logger.debug("OrganizationModel.getFirst: fetching first organization");
    const [organization] = await db
      .select()
      .from(schema.organizationsTable)
      .limit(1);
    logger.debug(
      { found: !!organization },
      "OrganizationModel.getFirst: completed",
    );
    return organization || null;
  }

  /**
   * Get or create the default organization
   */
  static async getOrCreateDefaultOrganization(): Promise<Organization> {
    logger.debug("OrganizationModel.getOrCreateDefaultOrganization: starting");
    // Try to get existing default organization
    const existingOrg = await OrganizationModel.getFirst();

    if (existingOrg) {
      logger.debug(
        { organizationId: existingOrg.id },
        "OrganizationModel.getOrCreateDefaultOrganization: found existing organization",
      );
      return existingOrg;
    }

    // Create default organization if none exists
    logger.debug(
      "OrganizationModel.getOrCreateDefaultOrganization: creating default organization",
    );
    const [createdOrg] = await db
      .insert(schema.organizationsTable)
      .values({
        id: "default-org",
        name: "Default Organization",
        slug: "default",
        createdAt: new Date(),
      })
      .returning();

    logger.debug(
      { organizationId: createdOrg.id },
      "OrganizationModel.getOrCreateDefaultOrganization: completed",
    );
    return createdOrg;
  }

  /**
   * Update an organization with partial data
   */
  static async patch(
    id: string,
    data: Partial<Organization>,
  ): Promise<Organization | null> {
    logger.debug(
      { id, dataKeys: Object.keys(data) },
      "OrganizationModel.patch: updating organization",
    );

    // Guard against empty updates - Drizzle throws "No values to set" on empty objects
    if (Object.keys(data).length === 0) {
      return OrganizationModel.getById(id);
    }

    const [updatedOrganization] = await db
      .update(schema.organizationsTable)
      .set(data)
      .where(eq(schema.organizationsTable.id, id))
      .returning();

    logger.debug(
      { id, updated: !!updatedOrganization },
      "OrganizationModel.patch: completed",
    );
    await cacheManager.delete(getOrganizationSettingsCacheKey(id));
    return updatedOrganization || null;
  }

  static async updateDefaultUserLimit(
    id: string,
    data: {
      limitValue: number | null;
      cleanupInterval?: OrganizationLimitCleanupInterval;
    },
  ): Promise<Organization | null> {
    const organization = await OrganizationModel.patch(id, {
      defaultUserLimitValue: data.limitValue,
      defaultUserLimitCleanupInterval: data.cleanupInterval ?? "1h",
    });

    if (!organization) {
      return null;
    }

    await OrganizationModel.syncDefaultUserLimits(id, {
      limitValue: organization.defaultUserLimitValue,
      cleanupInterval:
        organization.defaultUserLimitCleanupInterval ??
        organization.limitCleanupInterval ??
        "1h",
    });

    return organization;
  }

  /**
   * Get an organization by ID
   */
  static async getById(id: string): Promise<Organization | null> {
    logger.debug({ id }, "OrganizationModel.getById: fetching organization");
    const [organization] = await db
      .select()
      .from(schema.organizationsTable)
      .where(eq(schema.organizationsTable.id, id))
      .limit(1);

    logger.debug(
      { id, found: !!organization },
      "OrganizationModel.getById: completed",
    );
    return organization || null;
  }

  /**
   * Get the slim chat error UI setting with a short-lived cache.
   */
  static async getSlimChatErrorUi(id: string): Promise<boolean> {
    const cacheKey = getOrganizationSettingsCacheKey(id);
    const cached = await cacheManager.get<boolean>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const [organization] = await db
      .select({
        slimChatErrorUi: schema.organizationsTable.slimChatErrorUi,
      })
      .from(schema.organizationsTable)
      .where(eq(schema.organizationsTable.id, id))
      .limit(1);

    const slimChatErrorUi = organization?.slimChatErrorUi ?? false;
    try {
      await cacheManager.set(cacheKey, slimChatErrorUi);
    } catch {
      // Cache writes are best-effort here; tests and early startup may not
      // have the distributed cache initialized yet.
    }
    return slimChatErrorUi;
  }

  /**
   * Get appearance settings
   * Returns default appearance settings if no organization exists.
   */
  static async getAppearanceSettings(): Promise<AppearanceSettings> {
    const [organization] = await db
      .select({
        theme: schema.organizationsTable.theme,
        customFont: schema.organizationsTable.customFont,
        logo: schema.organizationsTable.logo,
        logoDark: schema.organizationsTable.logoDark,
        favicon: schema.organizationsTable.favicon,
        iconLogo: schema.organizationsTable.iconLogo,
        appName: schema.organizationsTable.appName,
        ogDescription: schema.organizationsTable.ogDescription,
        footerText: schema.organizationsTable.footerText,
        chatLinks: schema.organizationsTable.chatLinks,
        onboardingWizard: schema.organizationsTable.onboardingWizard,
        chatErrorSupportMessage:
          schema.organizationsTable.chatErrorSupportMessage,
        slimChatErrorUi: schema.organizationsTable.slimChatErrorUi,
        animateChatPlaceholders:
          schema.organizationsTable.animateChatPlaceholders,
      })
      .from(schema.organizationsTable)
      .limit(1);

    // Return defaults if no organization exists
    if (!organization) {
      return {
        theme: DEFAULT_THEME_ID,
        customFont: "lato" as OrganizationCustomFont,
        logo: null,
        logoDark: null,
        favicon: null,
        iconLogo: null,
        appName: null,
        ogDescription: null,
        footerText: null,
        chatLinks: null,
        onboardingWizard: null,
        chatErrorSupportMessage: null,
        slimChatErrorUi: false,
        animateChatPlaceholders: true,
      };
    }

    return organization;
  }

  static async syncDefaultUserLimits(
    organizationId: string,
    defaultLimit: {
      limitValue: number | null;
      cleanupInterval: Exclude<OrganizationLimitCleanupInterval, null>;
    },
  ): Promise<void> {
    if (defaultLimit.limitValue === null) {
      await db
        .delete(schema.limitsTable)
        .where(
          and(
            eq(schema.limitsTable.entityType, "user"),
            eq(schema.limitsTable.managedByDefaultUserLimit, true),
            buildOrganizationMemberLimitCondition(organizationId),
          ),
        );
      return;
    }

    const members = await db
      .select({ userId: schema.membersTable.userId })
      .from(schema.membersTable)
      .where(eq(schema.membersTable.organizationId, organizationId));

    if (members.length === 0) {
      return;
    }

    const existingManagedLimits = await db
      .select({
        entityId: schema.limitsTable.entityId,
      })
      .from(schema.limitsTable)
      .where(
        and(
          eq(schema.limitsTable.entityType, "user"),
          eq(schema.limitsTable.managedByDefaultUserLimit, true),
          buildOrganizationMemberLimitCondition(organizationId),
        ),
      );

    if (existingManagedLimits.length > 0) {
      await db
        .update(schema.limitsTable)
        .set({
          limitType: "token_cost",
          limitValue: defaultLimit.limitValue,
          model: null,
          cleanupInterval: defaultLimit.cleanupInterval,
        })
        .where(
          and(
            eq(schema.limitsTable.entityType, "user"),
            eq(schema.limitsTable.managedByDefaultUserLimit, true),
            buildOrganizationMemberLimitCondition(organizationId),
          ),
        );
    }

    const existingManagedUserIds = new Set(
      existingManagedLimits.map((limit) => limit.entityId),
    );
    const membersMissingManagedLimit = members.filter(
      (member) => !existingManagedUserIds.has(member.userId),
    );

    if (membersMissingManagedLimit.length === 0) {
      return;
    }

    await db.insert(schema.limitsTable).values(
      membersMissingManagedLimit.map((member) => ({
        entityType: "user" as const,
        entityId: member.userId,
        limitType: "token_cost" as const,
        limitValue: defaultLimit.limitValue as number,
        model: null,
        cleanupInterval: defaultLimit.cleanupInterval,
        managedByDefaultUserLimit: true,
      })),
    );
  }
}
export default OrganizationModel;

function buildOrganizationMemberLimitCondition(organizationId: string) {
  return sql`EXISTS (
    SELECT 1 FROM ${schema.membersTable}
    WHERE ${schema.membersTable.userId} = ${schema.limitsTable.entityId}
      AND ${schema.membersTable.organizationId} = ${organizationId}
  )`;
}

function getOrganizationSettingsCacheKey(organizationId: string) {
  return `${CacheKey.OrganizationSettings}-${organizationId}` as const;
}
