"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { InquiryForm } from "../../../backend/packages/config/inquiry-forms.cjs";
const Context = createContext<InquiryForm[] | undefined>(undefined);
export function InquiryFormSettings({ forms, children }: {
    forms?: InquiryForm[];
    children: ReactNode;
}) { return <Context.Provider value={forms}>{children}</Context.Provider>; }
export function useInquiryForm(service: string) { return useContext(Context)?.find(f => f.service === service); }
