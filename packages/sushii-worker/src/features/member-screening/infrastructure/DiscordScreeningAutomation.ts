import type { Client } from "discord.js";
import type { Logger } from "pino";

import type { ScreenedMessage } from "../application/MemberScreeningService";
import type {
  ActiveScreeningSettings,
  ScreeningAction,
  ScreeningVerdict,
} from "../domain/types";
import { isScreeningExempt } from "../presentation/events/screeningExemption";
import type { ScreeningPolicyStore } from "./ScreeningPolicyStore";

export class DiscordScreeningAutomation {
  constructor(
    private client: Client,
    private store: Pick<ScreeningPolicyStore, "claim" | "finish">,
    private logger: Logger,
  ) {}

  async run(
    msg: ScreenedMessage,
    settings: ActiveScreeningSettings,
    row: ScreeningVerdict,
    actions: ScreeningAction[],
  ) {
    const guild = this.client.guilds.cache.get(msg.guildId);
    const channel = guild?.channels.cache.get(msg.channelId);
    const bot = this.client.user;
    if (!guild || !bot || !channel?.isTextBased()) return;
    const [member, message] = await Promise.all([
      guild.members.fetch({ user: msg.author.id, force: true }),
      channel.messages.fetch({ message: msg.id, force: true }),
    ]);
    if (
      message.author.id !== msg.author.id ||
      message.content !== msg.content ||
      message.editedTimestamp ||
      member.joinedTimestamp !== msg.member.joinedAt.getTime() ||
      isScreeningExempt(guild, member.id, [...member.roles.cache.keys()])
    )
      return;

    const details = actions.map(
      (p) =>
        `${p.action} · ${p.name ?? p.id} ≥ ${Math.round(p.threshold * 100)}%`,
    );
    if (
      !(await this.store.claim(
        settings,
        row.id,
        "Pending · " + details.join(", "),
      ))
    )
      return;
    let deleted = false;
    let timedOut = false;
    const results: string[] = [];
    for (const [i, policy] of actions.entries()) {
      const reason = `Member screening #${row.id} · ${details[i]}`;
      let done = false;
      try {
        if (policy.action === "delete" && message.deletable) {
          await message.delete();
          deleted = done = true;
        }
        if (
          policy.action === "timeout" &&
          member.moderatable &&
          !member.isCommunicationDisabled()
        ) {
          await member.timeout(10 * 60_000, reason);
          timedOut = done = true;
        }
      } catch (err) {
        this.logger.warn(
          { err, verdictId: row.id, action: policy.action },
          "Screening action failed",
        );
      }
      results.push(
        `${details[i]}${policy.action === "timeout" ? " (10 min)" : ""} · ${done ? "applied" : "not applied"}`,
      );
    }
    await this.store.finish(
      row.id,
      results.join(" · "),
      deleted,
      timedOut ? bot.id : null,
    );
  }
}
