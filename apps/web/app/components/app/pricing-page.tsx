import { PUBLIC_MAIN_ID, PublicHeader } from '~/components/app/public-header'
import { CaretDownIcon } from '@phosphor-icons/react'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import { cn } from '@artifactshare/ui/utils'
import { BillingSelection } from '~/components/app/billing-toggle'
import { PlanCard } from '~/components/app/plan-card'
import { PublicFooter } from '~/components/app/public-footer'
import { Button } from '@artifactshare/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import type { Locale } from '~/i18n/messages'
import {
  type BillingCurrency,
  type BillingPlan,
  type PriceInterval,
} from '~/lib/billing-prices'
import { guidePath } from '~/lib/guides'
import { pricingCheckoutHref } from '~/lib/pricing-checkout'
import {
  comparisonValuesForCurrency,
  PRICING_COPY,
} from '~/lib/pricing-content'

export function PricingPage({
  locale,
  initialCurrency,
  signedIn,
  regressionRegions,
  regressionPrimary,
}: {
  locale: Locale
  initialCurrency: BillingCurrency
  signedIn: boolean
  regressionRegions?: {
    header?: string
    main?: string
    footer?: string
  }
  regressionPrimary?: string
}) {
  const c = PRICING_COPY[locale]
  const [currency, setCurrency] = useState(initialCurrency)
  const [interval, setBillingInterval] = useState<PriceInterval>('month')
  const [compareAll, setCompareAll] = useState(false)
  const comparisonRows = c.comparison.map((row) => {
    const values = comparisonValuesForCurrency(row.values, currency)
    return { row, values, same: values.every((value) => value === values[0]) }
  })
  const hasSameRows = comparisonRows.some(({ same }) => same)
  const comparisonBodyId = useId()
  const checkoutHref = (plan: BillingPlan) =>
    pricingCheckoutHref(plan, interval, currency, signedIn, locale)
  return (
    <>
      <PublicHeader data-regression-region={regressionRegions?.header} />
      <main
        id={PUBLIC_MAIN_ID}
        data-regression-region={regressionRegions?.main}
        className="text-foreground mx-auto max-w-6xl px-6 pt-18 pb-24 max-sm:px-4 max-sm:pt-10"
      >
        <section className="mx-auto max-w-3xl text-center">
          <p className="text-muted-foreground m-0 text-sm font-semibold">
            {c.eyebrow}
          </p>
          <h1 className="mt-3 mb-0 text-4xl leading-tight font-bold tracking-tight max-sm:text-3xl">
            {c.hero}
          </h1>
          <p className="text-muted-foreground mx-auto mt-5 mb-0 max-w-2xl text-lg leading-relaxed max-sm:text-base">
            {c.body}
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3 max-sm:flex-col">
            <BillingSelection
              copy={c}
              currency={currency}
              interval={interval}
              onCurrencyChange={setCurrency}
              onIntervalChange={setBillingInterval}
            />
          </div>
        </section>
        <section
          className="mt-11 grid items-stretch gap-4 md:grid-cols-3"
          aria-label={c.eyebrow}
        >
          {(['free', 'plus', 'team'] as const).map((plan) => (
            <PlanCard
              key={plan}
              plan={plan}
              currency={currency}
              interval={interval}
              copy={c}
            >
              <Button
                asChild
                variant={plan === 'team' ? 'default' : 'outline'}
                className="w-full"
                data-regression-primary={
                  plan === 'team' ? regressionPrimary : undefined
                }
              >
                <Link to={checkoutHref(plan)}>{c.choose[plan]}</Link>
              </Button>
            </PlanCard>
          ))}
        </section>
        <section className="mt-16 grid gap-10 lg:grid-cols-2">
          <div className="min-w-0">
            <h2 className="m-0 mb-4 text-2xl font-semibold">{c.compare}</h2>
            {hasSameRows && !compareAll ? (
              <p className="text-muted-foreground m-0 mb-3 text-sm sm:hidden">
                {c.compareShowingDifferences}
              </p>
            ) : null}
            <Table className="text-sm max-sm:table-fixed max-sm:text-xs max-sm:[overflow-wrap:anywhere]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead
                    className="py-3 whitespace-normal max-sm:w-1/3 max-sm:px-1"
                    scope="col"
                  >
                    {c.comparisonFeature}
                  </TableHead>
                  {['Free', 'Plus', 'Team'].map((plan) => (
                    <TableHead
                      key={plan}
                      className="py-3 text-center max-sm:px-1"
                      scope="col"
                    >
                      {plan}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody id={comparisonBodyId}>
                {comparisonRows.map(({ row, values, same }, rowIndex) => (
                  <TableRow
                    key={`comparison-row-${rowIndex}`}
                    data-same-in-every-plan={same ? '' : undefined}
                    className={cn(
                      'hover:bg-transparent',
                      same && !compareAll && 'max-sm:hidden',
                    )}
                  >
                    <TableHead
                      className="py-3 whitespace-normal max-sm:px-1"
                      scope="row"
                    >
                      {row.label}
                    </TableHead>
                    {values.map((value, planIndex) => {
                      const plan = (['free', 'plus', 'team'] as const)[
                        planIndex
                      ]
                      return (
                        <TableCell
                          className="py-3 text-center whitespace-normal max-sm:px-1"
                          key={`comparison-${rowIndex}-${plan}`}
                        >
                          {value}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {hasSameRows ? (
              <Button
                type="button"
                variant="outline"
                className="mt-4 w-full max-sm:min-h-11 sm:hidden"
                aria-expanded={compareAll}
                aria-controls={comparisonBodyId}
                onClick={() => setCompareAll((value) => !value)}
              >
                {c.compareAll}
                <CaretDownIcon
                  aria-hidden="true"
                  className={cn(compareAll && 'rotate-180')}
                />
              </Button>
            ) : null}
          </div>
          <div>
            <h2 className="m-0 mb-4 text-2xl font-semibold">{c.faq}</h2>
            <div className="border-border border-t">
              {c.faqs.map((faq, faqIndex) => (
                <div
                  className="border-border border-b py-4"
                  key={`faq-${faqIndex}`}
                >
                  <h3 className="m-0 text-sm font-semibold">{faq.question}</h3>
                  <p className="text-muted-foreground mt-1 mb-0 text-sm leading-relaxed">
                    {faq.answer}
                  </p>
                </div>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap gap-x-6">
              {c.guideLinks.map(({ slug, label }) => (
                <Link
                  key={slug}
                  to={guidePath(slug, locale)}
                  className="text-primary hover:text-primary-hover inline-flex items-center text-sm font-semibold max-sm:min-h-11"
                >
                  {label}
                </Link>
              ))}
            </div>
          </div>
        </section>
      </main>
      <PublicFooter data-regression-region={regressionRegions?.footer} />
    </>
  )
}
