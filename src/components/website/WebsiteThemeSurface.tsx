import type {CSSProperties,ReactNode} from "react";
import {websiteThemeStyle,type WebsiteTheme} from "../../../backend/packages/config/website-theme.cjs";
export function WebsiteThemeSurface({theme,children,className=""}:{theme?:WebsiteTheme;children:ReactNode;className?:string}){
  return <div className={`public-site ${className}`} data-website-theme={theme?.palette} data-website-font={theme?.fontFamily} data-website-text={theme?.textSize} data-website-shadow={theme?.cardShadow} style={websiteThemeStyle(theme) as CSSProperties}>{children}</div>;
}
