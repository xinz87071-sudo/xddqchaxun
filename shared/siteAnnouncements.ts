export interface SiteAnnouncement {
  id: string
  title: string
  body: string
  publishedAt: string
}

export interface SiteAnnouncementList {
  announcements: SiteAnnouncement[]
}

export const ANNOUNCEMENT_TITLE_LIMIT = 100
export const ANNOUNCEMENT_BODY_LIMIT = 5000
