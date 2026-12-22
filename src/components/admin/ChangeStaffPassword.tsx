"use client";
import { useRef, useState, type FormEvent } from "react";
export function ChangeStaffPassword() {
 const active = useRef(false);
 const [pending,setPending] = useState(false),[notice,setNotice] = useState(""),[complete,setComplete] = useState(false);
 async function submit(event: FormEvent<HTMLFormElement>) {
  event.preventDefault(); if(active.current) return;
  const form = event.currentTarget, fields = new FormData(form);
  const currentPassword = String(fields.get("currentPassword") || ""), newPassword = String(fields.get("newPassword") || "");
  if(newPassword.length < 10 || new TextEncoder().encode(newPassword).length > 72) {setNotice("Use at least 10 characters, up to 72 UTF-8 bytes.");return;}
  if(newPassword !== fields.get("confirmation")) {setNotice("The new passwords do not match.");return;}
  active.current = true;setPending(true);setNotice("");
  try {
   const response = await fetch("/api/auth/change-password",{method:"POST",credentials:"same-origin",redirect:"error",headers:{"Content-Type":"application/json"},body:JSON.stringify({currentPassword,newPassword})});
   const body = await response.json().catch(() => null);
   if(!response.ok || body?.ok !== true) {setNotice(response.status === 401 ? "The current password or session could not be verified. Check your password or sign in again." : "Password change was not confirmed. Try again.");return;}
   setComplete(true);form.reset();
  } catch {setNotice("Could not reach password settings. Try again.");}
  finally {active.current=false;setPending(false);form.reset();}
 }
 if(complete) return <p role="status">Password changed. Your sessions have been signed out. <a href="/admin/login" className="underline">Sign in again</a>.</p>;
 return <form onSubmit={submit} aria-busy={pending} className="mt-5 max-w-lg space-y-4">
 <p>Changing your password signs out all existing staff sessions.</p>
 {[["currentPassword","Current password","current-password"],["newPassword","New password","new-password"],["confirmation","Confirm new password","new-password"]].map(([name,label,autoComplete]) => <label key={name} className="block">{label}<input className="mt-1 block w-full rounded border border-line bg-surface p-3" name={name} autoComplete={autoComplete} type="password" required disabled={pending} aria-describedby="password-policy"/></label>)}
 <p id="password-policy">Use at least 10 characters, up to 72 UTF-8 bytes.</p>
 <button type="submit" disabled={pending} className="rounded border border-line px-4 py-3 font-semibold">{pending ? "Changing password…" : "Change Password"}</button>
 {notice && <p role="alert">{notice}</p>}
 </form>;
}
