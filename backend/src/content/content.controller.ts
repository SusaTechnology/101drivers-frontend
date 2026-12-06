import * as common from "@nestjs/common";
import * as swagger from "@nestjs/swagger";
import * as nestAccessControl from "nest-access-control";
import * as defaultAuthGuard from "../auth/defaultAuth.guard";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Content Management Controller
 *
 * GET  /api/content/:key  — public, returns the stored content for a key
 * PUT  /api/content/:key  — admin only, updates the content
 *
 * Uses the existing AppSetting table (key = CONTENT_<KEY>, value = HTML string or JSON).
 * No schema changes, no migrations.
 *
 * Valid keys: privacy, terms, help-driver, help-customer
 *
 * "referral-terms" is PUBLISH-GATED: its row stores an object
 * { published: boolean, content: string }. The public site renders the
 * content only when published=true (the owner flips the flag after the
 * lawyer has reviewed the wording). Other keys keep storing plain
 * strings / arrays exactly as before.
 */
@swagger.ApiTags("content")
@common.Controller("content")
export class ContentController {
  private static readonly VALID_KEYS = new Set([
    "agreement",
    "customer-agreement",
    "customer-privacy",
    "customer-terms",
    "privacy",
    "terms",
    "referral-terms",
    "help-driver",
    "help-customer",
  ]);

  private static readonly PREFIX = "CONTENT_";

  constructor(private readonly prisma: PrismaService) {}

  private toDbKey(key: string): string {
    return `${ContentController.PREFIX}${key.toUpperCase()}`;
  }

  private isValidKey(key: string): boolean {
    return ContentController.VALID_KEYS.has(key.toLowerCase());
  }

  /**
   * GET /api/content/:key
   * Public — returns { key, content } or { key, content: null } if not set.
   * For the publish-gated "referral-terms" key it also returns the
   * `published` flag, so the public page can show a placeholder until the
   * admin flips it (after legal review).
   */
  @common.Get(":key")
  async getContent(@common.Param("key") key: string) {
    if (!this.isValidKey(key)) {
      throw new common.NotFoundException(`Unknown content key: ${key}`);
    }

    const setting = await this.prisma.appSetting.findUnique({
      where: { key: this.toDbKey(key) },
    });

    if (key.toLowerCase() === "referral-terms") {
      const val = setting ? (setting.value as any) : null;
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return {
          key,
          content: typeof val.content === "string" ? val.content : null,
          published: val.published === true,
        };
      }
      return { key, content: null, published: false };
    }

    if (!setting) {
      return { key, content: null };
    }

    const val = setting.value as any;
    const content = typeof val === "string" ? val : val;

    return { key, content };
  }

  /**
   * PUT /api/content/:key
   * Admin only — updates the content.
   * Body: { content: string | any[], published?: boolean }
   *
   * For the publish-gated "referral-terms" key the row stores the object
   * { published, content }; `published` defaults to FALSE so content can
   * never go public accidentally — the admin toggles it in the editor
   * after legal review.
   */
  @common.Put(":key")
  @common.UseGuards(defaultAuthGuard.DefaultAuthGuard, nestAccessControl.ACGuard)
  @nestAccessControl.UseRoles({ resource: "User", action: "update", possession: "any" })
  async updateContent(
    @common.Param("key") key: string,
    @common.Body() body: { content: any; published?: boolean }
  ) {
    if (!this.isValidKey(key)) {
      throw new common.NotFoundException(`Unknown content key: ${key}`);
    }

    if (!body || body.content === undefined) {
      throw new common.BadRequestException("Content is required");
    }

    const dbKey = this.toDbKey(key);
    const value = body.content as any;

    if (key.toLowerCase() === "referral-terms") {
      await this.prisma.appSetting.upsert({
        where: { key: dbKey },
        update: { value: { published: body.published === true, content: value } },
        create: { key: dbKey, value: { published: body.published === true, content: value } },
      });
      return { success: true, key, published: body.published === true, message: "Content updated successfully." };
    }

    await this.prisma.appSetting.upsert({
      where: { key: dbKey },
      update: { value },
      create: { key: dbKey, value },
    });

    return { success: true, key, message: "Content updated successfully." };
  }
}
