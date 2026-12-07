"use client";
import React from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The standard back button admin pages place in the top bar's right
 * hemisphere. Goes back in history when possible; otherwise lands on the
 * admin config hub — never a dead end.
 */
export function AdminBackButton() {
  const navigate = useNavigate();

  const goBack = () => {
    if (window.history.length > 1) {
      window.history.back();
    } else {
      navigate({ to: "/admin-config" });
    }
  };

  return (
    <Button
      variant="outline"
      onClick={goBack}
      className="rounded-2xl font-extrabold shrink-0"
    >
      <ArrowLeft className="w-4 h-4 mr-1" />
      Back
    </Button>
  );
}
