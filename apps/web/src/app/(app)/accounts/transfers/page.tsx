import { Suspense } from "react";
import type { Metadata } from "next";
import { TransfersView } from "@/components/transfers/transfers-view";
import { Spinner } from "@/components/ui/spinner";
import { requireUserId } from "@/lib/dal";
import { listTransferPage } from "@/lib/finance/transfers";
import { buildTransfersHref, parseTransfersPage } from "@/lib/finance/transfers-query";

export const metadata: Metadata = {
  title: "انتقال بین حساب‌ها",
};

type SearchParams = Promise<{ page?: string | string[] }>;

async function AuthenticatedTransfers({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const userId = await requireUserId();
  const page = parseTransfersPage((await searchParams).page);
  const result = await listTransferPage(userId, page);

  return (
    <TransfersView
      transfers={result.items}
      page={page}
      prevHref={page > 1 ? buildTransfersHref(page - 1) : null}
      nextHref={result.hasMore ? buildTransfersHref(page + 1) : null}
    />
  );
}

function TransfersFallback() {
  return (
    <div className="mx-auto flex w-full max-w-5xl justify-center py-20">
      <Spinner className="size-6 text-muted-foreground" />
    </div>
  );
}

export default function TransfersPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  return (
    <Suspense fallback={<TransfersFallback />}>
      <AuthenticatedTransfers searchParams={searchParams} />
    </Suspense>
  );
}
