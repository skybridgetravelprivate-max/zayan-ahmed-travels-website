export type WebsiteTheme={palette:"classic"|"ocean"|"forest";corners:"soft"|"square";spacing:"comfortable"|"compact";workspaceAccent:"classic"|"ocean"|"forest"};
export function parseWebsiteTheme(value:unknown):WebsiteTheme;
export function websiteThemeStyle(value?:WebsiteTheme):Record<string,string>;
export function workspaceThemeStyle(value?:WebsiteTheme,dark?:boolean):Record<string,string>;
