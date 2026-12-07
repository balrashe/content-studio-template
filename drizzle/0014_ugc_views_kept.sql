-- A UGC refresh that reads no view count must not erase a good one. These record when the stored
-- views were last actually read and by which collector, so a kept value can say how old it is.
ALTER TABLE `ugc_posts` ADD `views_observed_at` text;
--> statement-breakpoint
ALTER TABLE `ugc_posts` ADD `views_source` text;
--> statement-breakpoint
UPDATE `ugc_posts` SET `views_observed_at`=`observed_at`,`views_source`=CASE WHEN `missing_reason` LIKE '%Apify%' OR `missing_reason` LIKE '%apify%' THEN 'apify' ELSE 'oneup' END WHERE `views` IS NOT NULL;
