import slack from './slack.svg';
import teams from './teams.svg';
import discord from './discord.svg';
import telegram from './telegram.svg';

// Brand artwork from the reference's Iconify Logos collection (SVG Porn).
export { slack, teams, discord, telegram };

/** Chat app logos by provider id. The App chat has none. */
export const chatAppLogoById: Record<string, string> = {
  slack,
  teams,
  discord,
  telegram,
};

export const providerAssetById: Record<string, string> = {};
