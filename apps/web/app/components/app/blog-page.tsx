import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import { Button } from '@artifactshare/ui/button'
import { Link } from 'react-router'
import { GuideMain, GuideProse, GuideShell } from '~/components/app/guide-shell'
import {
  guideHeroClassName,
  guideLeadClassName,
  guideSectionFollowClassName,
  guideStepLinkClassName,
  stackedTablesClassName,
} from '~/components/app/guide-styles'
import {
  GuideRail,
  GuideTocMobile,
  type GuideTocItem,
} from '~/components/app/guide-toc'
import { PublicFooter } from '~/components/app/public-footer'
import { PublicHeader } from '~/components/app/public-header'
import {
  entryMetaClassName,
  entrySurfaceClassName,
  entryTitleClassName,
} from '~/components/app/updates-page'
import { useT } from '~/hooks/use-t'
import { BLOG_PATH, BLOG_POSTS, blogPostPath } from '~/lib/blog'
import { formatUpdateDate } from '~/lib/update-date'

type BlogPost = (typeof BLOG_POSTS)[number]

function PublishedDate({ post }: { post: BlogPost }) {
  return (
    <time className={entryMetaClassName} dateTime={post.publishedDate}>
      {formatUpdateDate(post.publishedDate, 'ja')}
    </time>
  )
}

export function BlogListPage() {
  const { t } = useT()
  return (
    <>
      <PublicHeader />
      <GuideShell prose>
        <header className={guideHeroClassName}>
          <h1>{t('blog.title')}</h1>
          <p className={guideLeadClassName}>{t('blog.lead')}</p>
        </header>
        <div>
          {BLOG_POSTS.map((post) => (
            <article key={post.slug} className={entrySurfaceClassName}>
              <PublishedDate post={post} />
              <h2 className="m-0 mt-2 text-xl font-semibold tracking-tight">
                <Link to={blogPostPath(post)} className={entryTitleClassName}>
                  {post.title}
                </Link>
              </h2>
              <p className="text-muted-foreground m-0 mt-3 text-base">
                {post.description}
              </p>
            </article>
          ))}
        </div>
      </GuideShell>
      <PublicFooter />
    </>
  )
}

export function BlogPostPage({
  post,
  html,
  toc,
}: {
  post: BlogPost
  html: TrustedHtml
  toc: GuideTocItem[]
}) {
  const { t } = useT()
  return (
    <>
      <PublicHeader />
      <GuideShell>
        <GuideMain>
          <p className="m-0 mb-4 text-sm">
            <Link to={BLOG_PATH} className={guideStepLinkClassName}>
              {t('blog.title')}
            </Link>
          </p>
          <header className="mb-6">
            <h1 className="m-0 mb-3 text-3xl leading-tight font-bold tracking-tight text-balance">
              {post.title}
            </h1>
            <PublishedDate post={post} />
          </header>
          <GuideTocMobile items={toc} title={t('guide.onThisPage')} />
          <GuideProse
            data-toc-headings
            className={stackedTablesClassName}
            // react-doctor-disable-next-line react-doctor/dangerous-html-sink -- rendered from Markdown files in this repository
            dangerouslySetInnerHTML={{ __html: html }}
          />
          <div className={guideSectionFollowClassName}>
            <p className="m-0 mb-4">{t('skillsStart.ctaNote')}</p>
            <Button asChild size="lg" className="max-tablet:min-h-11">
              <Link to="/ja/skills/start">{t('skillsStart.cta')}</Link>
            </Button>
          </div>
        </GuideMain>
        <GuideRail items={toc} title={t('guide.onThisPage')} />
      </GuideShell>
      <PublicFooter />
    </>
  )
}
