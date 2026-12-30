# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
[Semantic Versioning](https://semver.org/).

## [2.25.9](https://github.com/inite-ai/inite-brain-service/compare/v2.25.8...v2.25.9) (2026-12-30)


### Bug Fixes

* **landing:** fit mobile docs headings and navigation ([#1165](https://github.com/inite-ai/inite-brain-service/issues/1165)) ([82ee267](https://github.com/inite-ai/inite-brain-service/commit/82ee26712d3605b641c3ec6460f36caede6f8557))
* **landing:** keep MCP connection commands and editor links within the phone screen ([#1168](https://github.com/inite-ai/inite-brain-service/issues/1168)) ([74db260](https://github.com/inite-ai/inite-brain-service/commit/74db260a69be5327924eb9c1cce7a34344b07667))

## [2.25.8](https://github.com/inite-ai/inite-brain-service/compare/v2.25.7...v2.25.8) (2026-12-29)


### Bug Fixes

* **facts:** withdraw independent support with retracted witnesses ([#1163](https://github.com/inite-ai/inite-brain-service/issues/1163)) ([d97b778](https://github.com/inite-ai/inite-brain-service/commit/d97b77822f5bab5ddf0a4ea71d2489956940ca5f))
* **mcp:** align discovery with deployed connectors ([#1159](https://github.com/inite-ai/inite-brain-service/issues/1159)) ([beafdf3](https://github.com/inite-ai/inite-brain-service/commit/beafdf372946e9c78a075448639650a60c751f97))

## [2.25.7](https://github.com/inite-ai/inite-brain-service/compare/v2.25.6...v2.25.7) (2026-12-29)


### Bug Fixes

* **dreams:** recheck primary evidence atomically before corroborating ([#1160](https://github.com/inite-ai/inite-brain-service/issues/1160)) ([2d580be](https://github.com/inite-ai/inite-brain-service/commit/2d580be4ff3711b215ca31db3f0aa46a90b50904))

## [2.25.6](https://github.com/inite-ai/inite-brain-service/compare/v2.25.5...v2.25.6) (2026-12-29)


### Bug Fixes

* **strategy:** enforce independent evidence across machine roles ([#1157](https://github.com/inite-ai/inite-brain-service/issues/1157)) ([c21fa5a](https://github.com/inite-ai/inite-brain-service/commit/c21fa5a98b87b80894b1f2cacd3eed85f225f844))
* **strategy:** require independent evidence for family advice ([#1155](https://github.com/inite-ai/inite-brain-service/issues/1155)) ([7752322](https://github.com/inite-ai/inite-brain-service/commit/7752322db97399adea6e6a02f8c4bff1f749a967))

## [2.25.5](https://github.com/inite-ai/inite-brain-service/compare/v2.25.4...v2.25.5) (2026-12-29)


### Bug Fixes

* **dreams:** refresh communities on visible fact changes and count stored members ([#1152](https://github.com/inite-ai/inite-brain-service/issues/1152)) ([f3b13b4](https://github.com/inite-ai/inite-brain-service/commit/f3b13b44739d4c6c217b0e7dc64898be62aad41b))

## [2.25.4](https://github.com/inite-ai/inite-brain-service/compare/v2.25.3...v2.25.4) (2026-12-28)


### Bug Fixes

* **ai:** read graph policies without triggering model backfill ([#1150](https://github.com/inite-ai/inite-brain-service/issues/1150)) ([1ecb4f9](https://github.com/inite-ai/inite-brain-service/commit/1ecb4f97008517ebd26de42eb9371eec288ed021))

## [2.25.3](https://github.com/inite-ai/inite-brain-service/compare/v2.25.2...v2.25.3) (2026-12-28)


### Bug Fixes

* **dreams:** serialize tenant runs and retain evidence for queued jobs ([#1148](https://github.com/inite-ai/inite-brain-service/issues/1148)) ([5dc57a6](https://github.com/inite-ai/inite-brain-service/commit/5dc57a61548feddff3529ce492c9eb30d377614d))

## [2.25.2](https://github.com/inite-ai/inite-brain-service/compare/v2.25.1...v2.25.2) (2026-12-27)


### Bug Fixes

* **deploy:** read the end of the Traefik access log by bytes in the edge check ([#1147](https://github.com/inite-ai/inite-brain-service/issues/1147)) ([bf283ba](https://github.com/inite-ai/inite-brain-service/commit/bf283ba2f1f0f52c49842045faf3b236861a0f3c))
* **monitoring:** give Tempo room for its working set ([#1145](https://github.com/inite-ai/inite-brain-service/issues/1145)) ([2893e0e](https://github.com/inite-ai/inite-brain-service/commit/2893e0efd505a9ee5a24fba45791fbee273bec6b))

## [2.25.1](https://github.com/inite-ai/inite-brain-service/compare/v2.25.0...v2.25.1) (2026-12-27)


### Bug Fixes

* **openapi:** the served OpenAPI document lists only public operations ([#1142](https://github.com/inite-ai/inite-brain-service/issues/1142)) ([d610357](https://github.com/inite-ai/inite-brain-service/commit/d6103574298afdfef786c73d553d4b84485c11d1))

## [2.25.0](https://github.com/inite-ai/inite-brain-service/compare/v2.24.3...v2.25.0) (2026-12-25)


### Features

* **auth:** JWTs are checked against the auth-service revocation feed; a denial is a moment ([#1138](https://github.com/inite-ai/inite-brain-service/issues/1138)) ([5a87356](https://github.com/inite-ai/inite-brain-service/commit/5a873561274c464ecaf1f03df7eab2fb5ec35115))

## [2.24.3](https://github.com/inite-ai/inite-brain-service/compare/v2.24.2...v2.24.3) (2026-12-25)


### Bug Fixes

* **admin:** platform-wide admin routes take the operator, and a tenant can be suspended ([a66a33e](https://github.com/inite-ai/inite-brain-service/commit/a66a33e3e415418ceb9bbb41ba903b7ebddf8620))
* **admin:** platform-wide admin routes take the operator, and reach-widening settings are deploy-only ([3dbfec6](https://github.com/inite-ai/inite-brain-service/commit/3dbfec6013507e00f9252cab0d2b8760b334048b))
* **admin:** settings that decide reach, disk access and trust are deploy-only ([2c2c32b](https://github.com/inite-ai/inite-brain-service/commit/2c2c32b5dc77dd6e61b6a59b14a7e1ecfad15220))
* **auth:** a demo session is never an admin, a credential or a key holder ([#1130](https://github.com/inite-ai/inite-brain-service/issues/1130)) ([572338e](https://github.com/inite-ai/inite-brain-service/commit/572338ef59cd656373042edfa4f5c5984788fbd0))
* **auth:** a person token without an organisation is not a tenant ([#1131](https://github.com/inite-ai/inite-brain-service/issues/1131)) ([5866ccd](https://github.com/inite-ai/inite-brain-service/commit/5866ccd996691249f781a4263236bec602d0cc17))
* **auth:** close the gaps left around the operator fence ([24e00d8](https://github.com/inite-ai/inite-brain-service/commit/24e00d83718b720f5915b9f41a0d3cb5729054ea))
* **auth:** limits follow the caller, and an ended account loses its keys ([#1132](https://github.com/inite-ai/inite-brain-service/issues/1132)) ([5003284](https://github.com/inite-ai/inite-brain-service/commit/5003284931035544d3d8fc991b428efe92461ebe))
* **deploy:** the api container is replaced beside the old one, and the worker stops before the new one starts ([#1134](https://github.com/inite-ai/inite-brain-service/issues/1134)) ([e59d918](https://github.com/inite-ai/inite-brain-service/commit/e59d91864ef8cc0ae4292b24447e2932d0374b8e))

## [2.24.2](https://github.com/inite-ai/inite-brain-service/compare/v2.24.1...v2.24.2) (2026-12-21)


### Bug Fixes

* **admin:** close the measured coverage section ([e07f53a](https://github.com/inite-ai/inite-brain-service/commit/e07f53a2266064116f97fd4a5eaab824268e105e))
* **dreams:** count actual summaries and report run outcomes ([1f3653d](https://github.com/inite-ai/inite-brain-service/commit/1f3653debd39384c53faba018146adaf270ca1cc))
* **dreams:** measure actual writes and distinguish empty runs ([42db071](https://github.com/inite-ai/inite-brain-service/commit/42db071ce2ca7ac373fbd4578a2c42e6aa71157d))

## [2.24.1](https://github.com/inite-ai/inite-brain-service/compare/v2.24.0...v2.24.1) (2026-12-14)


### Bug Fixes

* **code-memory:** count distinct rationales in topic recall ([#1113](https://github.com/inite-ai/inite-brain-service/issues/1113)) ([38d3649](https://github.com/inite-ai/inite-brain-service/commit/38d36493738ab08d4d38a3506b1d73643dc4fe08))

## [2.24.0](https://github.com/inite-ai/inite-brain-service/compare/v2.23.0...v2.24.0) (2026-12-11)


### Features

* **synthesize:** an answer read gives the cross-encoder time to score its whole window ([#1106](https://github.com/inite-ai/inite-brain-service/issues/1106)) ([fc4b6ca](https://github.com/inite-ai/inite-brain-service/commit/fc4b6ca96146d423011c6ca8a3863c33b355b401))


### Bug Fixes

* **forget:** forgetting an entity or a user takes the communities that summarised them ([#1104](https://github.com/inite-ai/inite-brain-service/issues/1104)) ([9b45b33](https://github.com/inite-ai/inite-brain-service/commit/9b45b33e29ad1d3d6465003060475e4f4e4f3409)), closes [#1101](https://github.com/inite-ai/inite-brain-service/issues/1101)
* **mcp:** an agent's session warms the idle-unloaded models, and workspace_status says which are cold ([#1107](https://github.com/inite-ai/inite-brain-service/issues/1107)) ([76f216b](https://github.com/inite-ai/inite-brain-service/commit/76f216b7ff4913a7ab15f25e195a343d3fec0621))
* **source-plane:** the private-egress opt-in refuses the metadata range in every IPv6 spelling ([#1102](https://github.com/inite-ai/inite-brain-service/issues/1102)) ([cf28c9a](https://github.com/inite-ai/inite-brain-service/commit/cf28c9a76eda8293b61807bd45ce5b458be80640))

## [2.23.0](https://github.com/inite-ai/inite-brain-service/compare/v2.22.1...v2.23.0) (2026-12-10)


### Features

* **search:** a caller can hand over its plan of the question — facets, period, subject — in any language ([#1100](https://github.com/inite-ai/inite-brain-service/issues/1100)) ([8988f1b](https://github.com/inite-ai/inite-brain-service/commit/8988f1b41f76ae2839524915673ed498e5537d1e))

## [2.22.1](https://github.com/inite-ai/inite-brain-service/compare/v2.22.0...v2.22.1) (2026-12-08)


### Bug Fixes

* **synthesize:** the scene lane finds scenes by their enriched summary only, and by what the question is about ([#1096](https://github.com/inite-ai/inite-brain-service/issues/1096)) ([6bd6876](https://github.com/inite-ai/inite-brain-service/commit/6bd6876313a7526aaf50cd85ad44041c2bd1ca69))

## [2.22.0](https://github.com/inite-ai/inite-brain-service/compare/v2.21.0...v2.22.0) (2026-12-08)


### Features

* **synthesize:** what happened in a session reaches the answer, from the scene summaries memory already writes ([#1094](https://github.com/inite-ai/inite-brain-service/issues/1094)) ([c8e33a2](https://github.com/inite-ai/inite-brain-service/commit/c8e33a2dd4f3132d10347f61c266bfa8471bf9a7))

## [2.21.0](https://github.com/inite-ai/inite-brain-service/compare/v2.20.1...v2.21.0) (2026-12-08)


### Features

* **search:** a question about "four weeks ago" also searches what was said four weeks ago ([#1092](https://github.com/inite-ai/inite-brain-service/issues/1092)) ([bd77932](https://github.com/inite-ai/inite-brain-service/commit/bd7793238e4f40e83a64ab5cab82a6896b51ed91))

## [2.20.1](https://github.com/inite-ai/inite-brain-service/compare/v2.20.0...v2.20.1) (2026-12-08)


### Bug Fixes

* **dreams:** when two facts say the same thing and one says more, the fuller one stays readable ([#1089](https://github.com/inite-ai/inite-brain-service/issues/1089)) ([a651dbd](https://github.com/inite-ai/inite-brain-service/commit/a651dbddffa7be3521104dc81ecb53662828f88b))

## [2.20.0](https://github.com/inite-ai/inite-brain-service/compare/v2.19.0...v2.20.0) (2026-12-07)


### Features

* **plugin:** Claude Code records tasks its tests verified as experience, and each prompt gets at most two lessons back ([#1080](https://github.com/inite-ai/inite-brain-service/issues/1080)) ([a703a9f](https://github.com/inite-ai/inite-brain-service/commit/a703a9f70750f3d3c3bc4ee4a611bf892a230386))
* **search:** search_knowledge shows every retrieved fact laid out by day, not the one or two above the largest relevance drop ([#1083](https://github.com/inite-ai/inite-brain-service/issues/1083)) ([ec93822](https://github.com/inite-ai/inite-brain-service/commit/ec9382253b33710e1ab12352906ef2395fca47b6))


### Bug Fixes

* **search:** a question about the time between two events retrieves each event, not one ([#1084](https://github.com/inite-ai/inite-brain-service/issues/1084)) ([5ef744a](https://github.com/inite-ai/inite-brain-service/commit/5ef744a0af34c41fcdda13e99731a1e4cd0d9a7b))
* **search:** a question asked as of a date ranks memory as it stood then, the same however late it runs ([#1085](https://github.com/inite-ai/inite-brain-service/issues/1085)) ([9c9956a](https://github.com/inite-ai/inite-brain-service/commit/9c9956abf6ea4868389d6dce94c6000d98c20439))
* **synthesize:** with no answer generated here, the reader gets the evidence the generator would have read, not the focus view's few facts ([#1082](https://github.com/inite-ai/inite-brain-service/issues/1082)) ([05ee28b](https://github.com/inite-ai/inite-brain-service/commit/05ee28bd3679f4cee18489ee02313a9ab62989dd))

## [2.19.0](https://github.com/inite-ai/inite-brain-service/compare/v2.18.0...v2.19.0) (2026-12-07)


### Features

* **experience:** client agents record verified outcomes, recall up to two distilled do/avoid strategies, and rate them ([#1078](https://github.com/inite-ai/inite-brain-service/issues/1078)) ([dae083e](https://github.com/inite-ai/inite-brain-service/commit/dae083ed85f19b71bd0380648699b3953e72869a))

## [2.18.0](https://github.com/inite-ai/inite-brain-service/compare/v2.17.0...v2.18.0) (2026-12-06)


### Features

* **experience:** client agents' experience rows have a schema, are fenced from Brain's own strategy lane and other users, and are erased with the user ([#1075](https://github.com/inite-ai/inite-brain-service/issues/1075)) ([0f333bf](https://github.com/inite-ai/inite-brain-service/commit/0f333bf65fe43f48027d68d7ecba305ffdbed108))
* **runs:** subagents of one orchestrated job keep private and shared working memory, promoted into durable memory only as a copy ([#1070](https://github.com/inite-ai/inite-brain-service/issues/1070)) ([b931ff3](https://github.com/inite-ai/inite-brain-service/commit/b931ff358fe08a78da33db8bc413173d3fa78c5b))


### Bug Fixes

* **forget:** user forget erases the user's orchestration runs, and the coverage gate sees aligned field definitions ([#1077](https://github.com/inite-ai/inite-brain-service/issues/1077)) ([0136622](https://github.com/inite-ai/inite-brain-service/commit/01366229e562f300d5544517f0edd706a23da15d))


### Performance Improvements

* **dreams:** fact resolution judges 6 candidates per fact, not 10, keeping 99% of what it finds ([#1073](https://github.com/inite-ai/inite-brain-service/issues/1073)) ([cd54901](https://github.com/inite-ai/inite-brain-service/commit/cd54901f8ed5f964a1b53bbb7fbf33df1106e5c3))

## [2.17.0](https://github.com/inite-ai/inite-brain-service/compare/v2.16.0...v2.17.0) (2026-12-06)


### Features

* **mcp:** an OAuth-only client can capture conversation turns with remember_conversation ([#1060](https://github.com/inite-ai/inite-brain-service/issues/1060)) ([82a3b6f](https://github.com/inite-ai/inite-brain-service/commit/82a3b6f38e9c1ef06db575e2424ebb15ced0ea60))
* **scope:** every read hides a run's memory, ahead of the run tools that write it ([#1064](https://github.com/inite-ai/inite-brain-service/issues/1064)) ([8dcd764](https://github.com/inite-ai/inite-brain-service/commit/8dcd7644a388759609835f9280c389637df21839)), closes [#1043](https://github.com/inite-ai/inite-brain-service/issues/1043)
* **synthesize:** a low_coverage decline names the gate that declined ([#1061](https://github.com/inite-ai/inite-brain-service/issues/1061)) ([05858cf](https://github.com/inite-ai/inite-brain-service/commit/05858cf4a9ff32bda17fa3e84aac7c266c5d7b7c))


### Bug Fixes

* **ingest:** an inferred name no longer renames the user, and a known entity the extractor declined is not merged on its name ([#1068](https://github.com/inite-ai/inite-brain-service/issues/1068)) ([117f322](https://github.com/inite-ai/inite-brain-service/commit/117f32297b9df9388f364d2e79e90d36c71b1a72))
* **search:** each facet of an "X and Y" question gets its fact, and an ordinal question sees the whole series ([#1069](https://github.com/inite-ai/inite-brain-service/issues/1069)) ([62dcdcf](https://github.com/inite-ai/inite-brain-service/commit/62dcdcfd3a1b72ebdfb79e5a939e1082824587e2))
* **synthesize:** a sentence that repeats its fact's date is no longer cut as a misread number ([#1062](https://github.com/inite-ai/inite-brain-service/issues/1062)) ([5c09518](https://github.com/inite-ai/inite-brain-service/commit/5c09518a81577d4297571132d9e30ee551c6203f))

## [2.16.0](https://github.com/inite-ai/inite-brain-service/compare/v2.15.4...v2.16.0) (2026-12-06)


### Features

* **auth:** brain:forget and brain:retention open the operator erasures without brain:admin ([#1056](https://github.com/inite-ai/inite-brain-service/issues/1056)) ([e4fd094](https://github.com/inite-ai/inite-brain-service/commit/e4fd09435260f8327f161ea24079b9f1f93ddff5))

## [2.15.4](https://github.com/inite-ai/inite-brain-service/compare/v2.15.3...v2.15.4) (2026-12-05)


### Bug Fixes

* **evidence:** speech recognition loads Whisper again after a deadline killed the decode ([#1052](https://github.com/inite-ai/inite-brain-service/issues/1052)) ([165c186](https://github.com/inite-ai/inite-brain-service/commit/165c186da1b3645c032306326eefb61379a07216))

## [2.15.3](https://github.com/inite-ai/inite-brain-service/compare/v2.15.2...v2.15.3) (2026-12-04)


### Bug Fixes

* **models:** a model unloaded for idling loads again, each in a process of its own ([#1049](https://github.com/inite-ai/inite-brain-service/issues/1049)) ([ce8a1fc](https://github.com/inite-ai/inite-brain-service/commit/ce8a1fcfa946e669bdebad4d44b4bcc058a9cc2f))

## [2.15.2](https://github.com/inite-ai/inite-brain-service/compare/v2.15.1...v2.15.2) (2026-12-03)


### Bug Fixes

* **deps:** cross-spawn 7.0.x -&gt; 7.1.2 (GHSA-ghv9-86vm-4v8m) ([bc87072](https://github.com/inite-ai/inite-brain-service/commit/bc87072f8cfdc61de53e9dcbf2d3d5d3847306cf))
* **ingest:** a REST fact write names its credential as the recorder, so answers can cite it ([#1041](https://github.com/inite-ai/inite-brain-service/issues/1041)) ([c7e6dcc](https://github.com/inite-ai/inite-brain-service/commit/c7e6dcc382ef525b955ea0f32df9eb832ab6aeef))
* **plugin:** session capture keeps when each thing was said, redacts secrets, and never holds the session ([#1044](https://github.com/inite-ai/inite-brain-service/issues/1044)) ([9adce87](https://github.com/inite-ai/inite-brain-service/commit/9adce87a2a76a845834153634781bb5ab337b148))

## [2.15.1](https://github.com/inite-ai/inite-brain-service/compare/v2.15.0...v2.15.1) (2026-11-30)


### Bug Fixes

* **affect:** contest and erase retry a SurrealDB transaction conflict instead of answering 500 ([#1023](https://github.com/inite-ai/inite-brain-service/issues/1023)) ([d0e63b4](https://github.com/inite-ai/inite-brain-service/commit/d0e63b40d049b56698d2073de77710292b28d53f)), closes [#1019](https://github.com/inite-ai/inite-brain-service/issues/1019)
* **billing:** a paid pack's key is brain:domain_pack:&lt;id&gt;; the bare key still opens it ([e77a242](https://github.com/inite-ai/inite-brain-service/commit/e77a242b871bb800ee285897a87f222fcb8b0fd4))
* **billing:** a paid pack's key is brain:domain_pack:&lt;id&gt;; the bare key still opens it ([8a5d403](https://github.com/inite-ai/inite-brain-service/commit/8a5d40306418897277a9f749e02708beba9783f7))


### Performance Improvements

* **db:** a tenant scope skips the probe, USE and LETs its connection already paid for ([#1025](https://github.com/inite-ai/inite-brain-service/issues/1025)) ([e638c40](https://github.com/inite-ai/inite-brain-service/commit/e638c401139431e4dddc243ab705d91ec95170fc))
* **db:** scopes of one request share one tenant connection per role and caller ([#1029](https://github.com/inite-ai/inite-brain-service/issues/1029)) ([31cb8d4](https://github.com/inite-ai/inite-brain-service/commit/31cb8d430eed4db4035de9a231bb9c2acb6f1933))

## [2.15.0](https://github.com/inite-ai/inite-brain-service/compare/v2.14.0...v2.15.0) (2026-11-30)


### Features

* **models:** the model host loads models on demand and unloads them when idle ([#1022](https://github.com/inite-ai/inite-brain-service/issues/1022)) ([3b66b6c](https://github.com/inite-ai/inite-brain-service/commit/3b66b6c585a66929f727a3b98182593d4e8e860e))


### Bug Fixes

* **compaction:** the LLM summary generator reports its metrics ([#1014](https://github.com/inite-ai/inite-brain-service/issues/1014)) ([92e9eef](https://github.com/inite-ai/inite-brain-service/commit/92e9eefd0d1da35080e8dc05f2ca101ccf9a24a3))


### Performance Improvements

* **db:** forget, derive flip, job claim and own-entity edges read through indexes ([#1010](https://github.com/inite-ai/inite-brain-service/issues/1010)) ([8aca456](https://github.com/inite-ai/inite-brain-service/commit/8aca4567826426448ed6140bacff794f666832f6))
* **entities:** entity resolution and dedup find name neighbours through an HNSW index ([#1013](https://github.com/inite-ai/inite-brain-service/issues/1013)) ([9b066f3](https://github.com/inite-ai/inite-brain-service/commit/9b066f39c3d704e2f875fff3ca00e17d0510cfe0))

## [2.14.0](https://github.com/inite-ai/inite-brain-service/compare/v2.13.1...v2.14.0) (2026-11-30)


### Features

* **models:** one model host per box serves the local ONNX models; api and worker load none when MODEL_SERVICE_URL is set ([#1016](https://github.com/inite-ai/inite-brain-service/issues/1016)) ([72dbcaa](https://github.com/inite-ai/inite-brain-service/commit/72dbcaaf88e057ea69cdd04098cab757fc469342))

## [2.13.1](https://github.com/inite-ai/inite-brain-service/compare/v2.13.0...v2.13.1) (2026-11-29)


### Performance Improvements

* **communities:** label propagation sweeps integer-indexed typed arrays instead of string-keyed Maps ([#1009](https://github.com/inite-ai/inite-brain-service/issues/1009)) ([1be29ed](https://github.com/inite-ai/inite-brain-service/commit/1be29ed012b3689868b1a844c8d30e9181bc644b)), closes [#1005](https://github.com/inite-ai/inite-brain-service/issues/1005)
* **evidence:** PDF and speech decoding run on the worker role, in a thread a deadline can terminate ([#1012](https://github.com/inite-ai/inite-brain-service/issues/1012)) ([68e93b4](https://github.com/inite-ai/inite-brain-service/commit/68e93b48d5330c7df174fd0a1e1469214b31161d))
* **ingest:** stamp grounding per status and score cosine in SurrealDB, not in JS ([#1007](https://github.com/inite-ai/inite-brain-service/issues/1007)) ([faf125f](https://github.com/inite-ai/inite-brain-service/commit/faf125feeed1f87e5c038b67bb7bd35ce00b99e5))
* **search:** extraction and search hot paths do the same work once ([#1006](https://github.com/inite-ai/inite-brain-service/issues/1006)) ([f7894a0](https://github.com/inite-ai/inite-brain-service/commit/f7894a0a2b75eede4cb945284b50cf4873fac453))
* **synthesize:** an answer takes one pooled connection per lane and asks linked sources at once ([#1003](https://github.com/inite-ai/inite-brain-service/issues/1003)) ([20d7b4b](https://github.com/inite-ai/inite-brain-service/commit/20d7b4b7909e5569d70f80ff46ab42c435117244))

## [2.13.0](https://github.com/inite-ai/inite-brain-service/compare/v2.12.1...v2.13.0) (2026-11-29)


### Features

* **blog:** family research block and three articles by measured demand ([#898](https://github.com/inite-ai/inite-brain-service/issues/898)) ([dde96d1](https://github.com/inite-ai/inite-brain-service/commit/dde96d112f4552ae3b19b6f2cbbaccc8bde2605b))
* **demo:** Ana's read-only demo workspace on the family demo tenant, with /api/auth/demo in the landing ([#923](https://github.com/inite-ai/inite-brain-service/issues/923)) ([d433afc](https://github.com/inite-ai/inite-brain-service/commit/d433afc4dad11cf23da6d10c63373529bf2a1ed5))


### Bug Fixes

* **e2e:** the Docker e2e suite stops flaking: store conflicts are retried, the changefeed cron stays out of its spec ([#994](https://github.com/inite-ai/inite-brain-service/issues/994)) ([c0de1cd](https://github.com/inite-ai/inite-brain-service/commit/c0de1cda3400178d5757b85516501edd5b790f04))

## [2.12.1](https://github.com/inite-ai/inite-brain-service/compare/v2.12.0...v2.12.1) (2026-11-28)


### Bug Fixes

* **admin:** operator surfaces stop returning memory content past the PII and user fences ([#988](https://github.com/inite-ai/inite-brain-service/issues/988)) ([6e0982a](https://github.com/inite-ai/inite-brain-service/commit/6e0982a8b50022269d4baef05e5ea4487081e8d2))
* **read:** beliefs, scenes, entities, summaries, diffs, composers and links keep personal memory personal ([#989](https://github.com/inite-ai/inite-brain-service/issues/989)) ([af03b0c](https://github.com/inite-ai/inite-brain-service/commit/af03b0c23065846583c9f601c8177bed8cf8cd0c))

## [2.12.0](https://github.com/inite-ai/inite-brain-service/compare/v2.11.0...v2.12.0) (2026-11-28)


### Features

* **forget:** a forgotten user stays forgotten when work accepted before the forget finishes after it ([e544966](https://github.com/inite-ai/inite-brain-service/commit/e5449667b8b2b67c961b2b74e09be7f4b7d15f8e))
* **forget:** a forgotten user stays forgotten when work accepted before the forget finishes after it ([37b8e4b](https://github.com/inite-ai/inite-brain-service/commit/37b8e4b43e15f992cc779c4406e08e327a06ce36))
* **ingest:** a mention carries its caller's meta, checked like a document's and erased with the user ([3e837c0](https://github.com/inite-ai/inite-brain-service/commit/3e837c0f3e90ffec34280c09f5231f02a8a38435))
* **ingest:** a mention carries its caller's meta, checked like a document's and erased with the user ([c5bc262](https://github.com/inite-ai/inite-brain-service/commit/c5bc2623678d7d44ec47162bde36a787e3c9bb7a))
* **registry:** every boot publishes the first-party packs, so a release carries them into the registry ([ffa87f8](https://github.com/inite-ai/inite-brain-service/commit/ffa87f8c3c864b5b90f8c37a15806e430dd4c306))
* **registry:** every boot publishes the first-party packs, so a release carries them into the registry ([fa69ffd](https://github.com/inite-ai/inite-brain-service/commit/fa69ffdd981efcdc64d9c136cdf2002903f0b0e2))
* **retention:** a tenant can have a person's memory erased after a stretch without contact ([a135541](https://github.com/inite-ai/inite-brain-service/commit/a135541d10ab458a4fecbb929dd58ea17c546bcd))
* **retention:** a tenant can have a person's memory erased after a stretch without contact ([6a60dc9](https://github.com/inite-ai/inite-brain-service/commit/6a60dc9f94c497c8fac6a3879c47c3c28e942bb5))
* **seo:** one company in the graph — the product is a node of INITE, not an Organization ([#949](https://github.com/inite-ai/inite-brain-service/issues/949)) ([56f5495](https://github.com/inite-ai/inite-brain-service/commit/56f5495a3398d512ae40e0035c468481a01894a0))
* **tenants:** one product machine client keeps each client company's memory in a child tenant of its own ([82c7036](https://github.com/inite-ai/inite-brain-service/commit/82c7036d260d12cb08a5481fb6b60c401043a2dc))
* **tenants:** one product machine client keeps each client company's memory in a child tenant of its own ([f604800](https://github.com/inite-ai/inite-brain-service/commit/f6048002f5bea468cb46dd9162b70d832bdc129d))
* **throttle:** a queued mention is an enqueue, and the model-route cap counts only the routes that ask for it ([5351f40](https://github.com/inite-ai/inite-brain-service/commit/5351f4007c31f8c64ddf03891fa7f08db84068df))
* **throttle:** a queued mention is an enqueue, and the model-route cap counts only the routes that ask for it ([a37b54d](https://github.com/inite-ai/inite-brain-service/commit/a37b54d73ddb9d337fcced9c3a1bc8c96bfb86cd))


### Bug Fixes

* **ingest:** one code for a refused meta bag, and the strict default said where it is read ([c3c7d9a](https://github.com/inite-ai/inite-brain-service/commit/c3c7d9a08960dd858e54604e561f8ef124504e19))
* **ingest:** one code for a refused meta bag; strict-by-default stated where it is read ([af5c8a0](https://github.com/inite-ai/inite-brain-service/commit/af5c8a06b2ee35d7bbeaef5dbf2d209854277bfd))
* **ingest:** two people who share a name stay two when the judge hedges or their facts use other words ([#961](https://github.com/inite-ai/inite-brain-service/issues/961)) ([f28b0a2](https://github.com/inite-ai/inite-brain-service/commit/f28b0a26306dcfbfcb490420fc2a1bdd3f4843bd))
* **live:** the fact stream pushes only what the subscriber may read — user, circle and row-policy fences ([#985](https://github.com/inite-ai/inite-brain-service/issues/985)) ([6ff748d](https://github.com/inite-ai/inite-brain-service/commit/6ff748dd0cc6f17ed50943289a70c8bec436eaf1))
* **read:** agent QA timeline, digests, safety events and artifacts read behind the user, PII and scope fences ([#987](https://github.com/inite-ai/inite-brain-service/issues/987)) ([4f70c00](https://github.com/inite-ai/inite-brain-service/commit/4f70c00d62f017c3e01e05d1a23b9c259423d7cb))
* **security:** close the open code-scanning findings in the source plane ([#986](https://github.com/inite-ai/inite-brain-service/issues/986)) ([cea15fc](https://github.com/inite-ai/inite-brain-service/commit/cea15fce89098ad434d8e107815dde5d6fff1445))
* **source-plane:** a user-bound key reads and writes only its own items, connections and evidence ([#984](https://github.com/inite-ai/inite-brain-service/issues/984)) ([de6b320](https://github.com/inite-ai/inite-brain-service/commit/de6b32094eaf43b4c1ce49f0b6ac3427184029b8))
* **source-plane:** the item drawer reads through the user, PII and predicate-scope fences ([#980](https://github.com/inite-ai/inite-brain-service/issues/980)) ([a12d1e9](https://github.com/inite-ai/inite-brain-service/commit/a12d1e9e1f8ed66e099675e825318b1a1df54aaa))
* **test:** repos the tests make with git take no GIT_* from a commit hook ([83cd33d](https://github.com/inite-ai/inite-brain-service/commit/83cd33d95c4abc901929bf06f1319030e70ac30a))
* **test:** repos the tests make with git take no GIT_* from a commit hook ([16d67a2](https://github.com/inite-ai/inite-brain-service/commit/16d67a2f427b7ac5666c838fecd641e3ae0fa4f9))

## [2.11.0](https://github.com/inite-ai/inite-brain-service/compare/v2.10.0...v2.11.0) (2026-11-14)


### Features

* **models:** server-side models follow the tenant's plan, with a harness queue for the rest ([#956](https://github.com/inite-ai/inite-brain-service/issues/956)) ([38dbc03](https://github.com/inite-ai/inite-brain-service/commit/38dbc03c014ce9e090b323f79adc57ed96bcdd38))


### Bug Fixes

* **forget:** user forget erases the facts Brain refused about the user ([ae425eb](https://github.com/inite-ai/inite-brain-service/commit/ae425eb8b4c7816b115ebdbbc6016ad39c977823))
* **forget:** user forget erases the facts Brain refused about the user ([9d52358](https://github.com/inite-ai/inite-brain-service/commit/9d52358cf95ee65cbf091e8eaf8e0285c30c78cd))
* **settings:** the pre-boot settings store signs in at SURREALDB_AUTH_LEVEL ([#954](https://github.com/inite-ai/inite-brain-service/issues/954)) ([0048d87](https://github.com/inite-ai/inite-brain-service/commit/0048d87caafe6867f3e099a65e0bfca12d1acb2e))

## [2.10.0](https://github.com/inite-ai/inite-brain-service/compare/v2.9.0...v2.10.0) (2026-11-14)


### Features

* **db:** brain can run as a namespace owner instead of a root user (SURREALDB_AUTH_LEVEL=namespace) ([#951](https://github.com/inite-ai/inite-brain-service/issues/951)) ([d02b26e](https://github.com/inite-ai/inite-brain-service/commit/d02b26ee563f0471838a76b7e086f0bbc1201f28))


### Bug Fixes

* **ci:** the deploy reads the auth level from the step env — an inline expression broke the workflow file ([#952](https://github.com/inite-ai/inite-brain-service/issues/952)) ([d491c1e](https://github.com/inite-ai/inite-brain-service/commit/d491c1e8e04ffc8c425757f338cbc920481be63a))
* **db:** data migrations judge the rows, not an index over them ([#950](https://github.com/inite-ai/inite-brain-service/issues/950)) ([1b144e7](https://github.com/inite-ai/inite-brain-service/commit/1b144e7fd1fb681b31acebd807b05203f6116dd7))

## [2.9.0](https://github.com/inite-ai/inite-brain-service/compare/v2.8.1...v2.9.0) (2026-11-13)


### Features

* **auth:** brain:erase, a scope that only erases one person ([261de6f](https://github.com/inite-ai/inite-brain-service/commit/261de6f2a1ce83d03e4616c8ad32e0aeec3fbaa3))
* **auth:** brain:erase, a scope that only erases one person ([f960c20](https://github.com/inite-ai/inite-brain-service/commit/f960c202181f0c5420d50ac2fd70e7b23d30251e))
* **db:** row fixes run as verified data migrations, so a backfill can no longer silently do nothing ([#941](https://github.com/inite-ai/inite-brain-service/issues/941)) ([0c84f3e](https://github.com/inite-ai/inite-brain-service/commit/0c84f3e4601fa1872065cf672cbeaf2d24ace2e0))
* **embedder:** every vector write declares its embedding space ([#942](https://github.com/inite-ai/inite-brain-service/issues/942)) ([d5a593d](https://github.com/inite-ai/inite-brain-service/commit/d5a593d7a22947dfe0600489c3a02531c0e45ad3))
* **entities:** people, organisations and documents get entity types of their own, and an entity keeps the type it was extracted with ([#939](https://github.com/inite-ai/inite-brain-service/issues/939)) ([e2a4b9d](https://github.com/inite-ai/inite-brain-service/commit/e2a4b9d6d0b4198ca344a6b1147ba8c3d03713db))
* **evidence:** a fragment's raw read serves its part — the image region or the recording span, not the whole file ([#930](https://github.com/inite-ai/inite-brain-service/issues/930)) ([2f7ed5a](https://github.com/inite-ai/inite-brain-service/commit/2f7ed5add76b42e3061797c95c2fc1e43ed51a16))
* **synthesize:** a provider outage is announced as model_unavailable, never as an empty memory ([#946](https://github.com/inite-ai/inite-brain-service/issues/946)) ([b7f7db1](https://github.com/inite-ai/inite-brain-service/commit/b7f7db1dc0054e13514edbbc3abf39027a741062))


### Bug Fixes

* **db:** 0193 marks only real duplicates — the key backfill no longer reads every row as one ([#944](https://github.com/inite-ai/inite-brain-service/issues/944)) ([a3cd7e4](https://github.com/inite-ai/inite-brain-service/commit/a3cd7e45086dce960c81ab42b4fefde20c42e099))
* **db:** a long or failing migration no longer loses its lease, hides drift or bricks a tenant ([#938](https://github.com/inite-ai/inite-brain-service/issues/938)) ([9c68bc5](https://github.com/inite-ai/inite-brain-service/commit/9c68bc534176176ba1ab7391aeca62607de07a89))
* **db:** record ids are bound as (table, key), never parsed from a composed string ([#940](https://github.com/inite-ai/inite-brain-service/issues/940)) ([3b0d070](https://github.com/inite-ai/inite-brain-service/commit/3b0d07008ca470ce64c3dc5c213208d4a77b9680))
* **deps:** patched hono, @hono/node-server, minimatch and glob across every lockfile ([#929](https://github.com/inite-ai/inite-brain-service/issues/929)) ([863f2a8](https://github.com/inite-ai/inite-brain-service/commit/863f2a8257aefe18c542e696727a7bf9be08afc8))
* **episodes:** a turn is unique per user — two users sharing client conversation ids no longer collapse into one episode ([#936](https://github.com/inite-ai/inite-brain-service/issues/936)) ([c8aadd6](https://github.com/inite-ai/inite-brain-service/commit/c8aadd673a9e060d39009d52f86b3385037e8f9c))
* **search:** the HNSW legs ask the catalogue whether the index is usable; update-story pins its reverse-lookup index ([#932](https://github.com/inite-ai/inite-brain-service/issues/932)) ([70bc5c3](https://github.com/inite-ai/inite-brain-service/commit/70bc5c3d2d261d3c88fbc3cd112b7dc3e2f400c5))

## [2.8.1](https://github.com/inite-ai/inite-brain-service/compare/v2.8.0...v2.8.1) (2026-11-13)


### Bug Fixes

* **db:** commit a migration's analyzers before its indexes, and alert on a tenant blocked by a migration ([#934](https://github.com/inite-ai/inite-brain-service/issues/934)) ([a03eba5](https://github.com/inite-ai/inite-brain-service/commit/a03eba5e1a0a7c2073e86c2ebae8a77f2dc85def))

## [2.8.0](https://github.com/inite-ai/inite-brain-service/compare/v2.7.0...v2.8.0) (2026-11-12)


### Features

* **affect:** infer how a consenting person seemed to feel from their own words — observations that quote them, never a trait ([#913](https://github.com/inite-ai/inite-brain-service/issues/913)) ([5bc9c2f](https://github.com/inite-ai/inite-brain-service/commit/5bc9c2f737119eab45f980c98fb3d7346b0a3246))
* **affect:** relationship_context serves how a person has seemed to feel — signals against their own baseline, never their state ([#914](https://github.com/inite-ai/inite-brain-service/issues/914)) ([6d7a2c0](https://github.com/inite-ai/inite-brain-service/commit/6d7a2c05a29774c49598b16511c41a4f2268a5ab))
* **affect:** voice affect behind every gate the AI Act asks for — allowed deployment context, the person's consent and notice, their own voice, the operator's model ([#920](https://github.com/inite-ai/inite-brain-service/issues/920)) ([f612892](https://github.com/inite-ai/inite-brain-service/commit/f61289223fe6f21fbb2d18454bf93d0a9b296111))
* **evidence:** OCR reads in the tenant's own language — Portuguese, Spanish, French and German models ship ([#904](https://github.com/inite-ai/inite-brain-service/issues/904)) ([648527d](https://github.com/inite-ai/inite-brain-service/commit/648527d33ce3f96fd050ad35dfd77756573c36eb))
* **evidence:** speech becomes memory — local speech to text for audio and the sound of video ([#908](https://github.com/inite-ai/inite-brain-service/issues/908)) ([11752d2](https://github.com/inite-ai/inite-brain-service/commit/11752d27af761790f2f13a7a283a9d3632bece5b))
* **evidence:** the words an image yields become memory — OCR runs bridge to the document pipeline ([#903](https://github.com/inite-ai/inite-brain-service/issues/903)) ([03284c1](https://github.com/inite-ai/inite-brain-service/commit/03284c18b8b2e5585a6b09da6f42a9b254e2b3ad))
* **harness:** the connected agent reads images the keyless server cannot see ([#906](https://github.com/inite-ai/inite-brain-service/issues/906)) ([6bfbd35](https://github.com/inite-ai/inite-brain-service/commit/6bfbd357d6100fe1a9ffe4b56c9e4640bd46f528))
* **mcp:** read_media and upload_media — an agent sees the images memory cites and hands memory its files ([#907](https://github.com/inite-ai/inite-brain-service/issues/907)) ([cd370db](https://github.com/inite-ai/inite-brain-service/commit/cd370db2e9052b280e058ac57d4e74df55c08e61))
* **privacy:** a minor's own consent to inference does not count — the operator records age and guardians, and only a guardian's grant does ([#917](https://github.com/inite-ai/inite-brain-service/issues/917)) ([2397372](https://github.com/inite-ai/inite-brain-service/commit/239737296e081f046bd4bfdc469693222bc90596))
* **privacy:** a person sees, erases and contests their emotional data, and gives and withdraws consent to inference ([#912](https://github.com/inite-ai/inite-brain-service/issues/912)) ([6c71308](https://github.com/inite-ai/inite-brain-service/commit/6c713083ccb66843901a3a023408d6822393cb68))
* **privacy:** a predicate's sensitivity class fences its reads — affect and health need brain:read_pii ([#910](https://github.com/inite-ai/inite-brain-service/issues/910)) ([be51624](https://github.com/inite-ai/inite-brain-service/commit/be51624536c99cb566350fc3df1b7b9a255030f7))
* **provenance:** every fact says where its claim came from — stated, inferred, a hypothesis, or confirmed ([#911](https://github.com/inite-ai/inite-brain-service/issues/911)) ([eed5cd0](https://github.com/inite-ai/inite-brain-service/commit/eed5cd0c340abc4a2f07216819fc268678f1474e))
* **residency:** a tenant's memory lives in one region — each deployment serves only its region's tenants and refuses the rest with 421 ([#919](https://github.com/inite-ai/inite-brain-service/issues/919)) ([9a22b22](https://github.com/inite-ai/inite-brain-service/commit/9a22b2290bf537bd24be1f48ffcaa8c3a1544abc))
* **safety:** read a person's words for a risk of suicide or self-harm, keep the operator's protocol record, report it without identifiers ([#918](https://github.com/inite-ai/inite-brain-service/issues/918)) ([7686aa3](https://github.com/inite-ai/inite-brain-service/commit/7686aa3e334b63e7135b10219c5ed2cbda06ea6f))
* **search:** the lexical legs match words by their stems in the row's own language ([#901](https://github.com/inite-ai/inite-brain-service/issues/901)) ([cf518c2](https://github.com/inite-ai/inite-brain-service/commit/cf518c2bbebb75ae279aea850dff16e91c8fd07c))

## [2.7.0](https://github.com/inite-ai/inite-brain-service/compare/v2.6.0...v2.7.0) (2026-11-03)


### Features

* **ai:** a workspace has a daily model budget, and a failing provider stops being called ([#872](https://github.com/inite-ai/inite-brain-service/issues/872)) ([365730b](https://github.com/inite-ai/inite-brain-service/commit/365730bdf3302561bfd1680df4ca68f0337d9ba1))
* **api:** a write retried with the same Idempotency-Key replays the first answer ([#839](https://github.com/inite-ai/inite-brain-service/issues/839)) ([60a693a](https://github.com/inite-ai/inite-brain-service/commit/60a693ab75e5b0295e20a99336319f286d34ed61))
* **api:** errors are RFC 9457 problem details ([#838](https://github.com/inite-ai/inite-brain-service/issues/838)) ([695c646](https://github.com/inite-ai/inite-brain-service/commit/695c646e4115dc622dbd9e98515191c8a8cbc13b))
* **api:** lists page by an opaque keyset cursor — `nextCursor` out, `cursor` in ([#856](https://github.com/inite-ai/inite-brain-service/issues/856)) ([798e147](https://github.com/inite-ai/inite-brain-service/commit/798e147a179e45e0b2e32bcc9e1f3c7bb06e5412))
* **db:** an edited shipped migration fails CI, and a database that applied a different one says so ([#869](https://github.com/inite-ai/inite-brain-service/issues/869)) ([82dc00b](https://github.com/inite-ai/inite-brain-service/commit/82dc00b7f3109e6f522708fa4fb19f27f6a1ed4b))
* **dreams:** the nightly dedup finds duplicates by name, not only by name-embedding cosine ([#890](https://github.com/inite-ai/inite-brain-service/issues/890)) ([b68e1e6](https://github.com/inite-ai/inite-brain-service/commit/b68e1e6acc875fe0c61713abb82d2f7629fd70a9))
* **facts:** conflict resolution without hand-set weights; what a source stops saying stops being open ([#833](https://github.com/inite-ai/inite-brain-service/issues/833)) ([fb03f39](https://github.com/inite-ai/inite-brain-service/commit/fb03f3911763ba8d83f6eeafa213cd7d6d2a9adb))
* **ingest:** a credential pasted into a conversation is masked before it becomes memory ([#864](https://github.com/inite-ai/inite-brain-service/issues/864)) ([cbba70d](https://github.com/inite-ai/inite-brain-service/commit/cbba70da5bc067968d6895c6d23de924f19a6c71))
* **ingest:** the entity judge sees a candidate from every blocking key, not just the first that found one ([#889](https://github.com/inite-ai/inite-brain-service/issues/889)) ([e9996a5](https://github.com/inite-ai/inite-brain-service/commit/e9996a54fe22e10fdd6586afcba7af7dbef6e30a))
* **mcp:** a call beyond the token's scopes is a 403 scope challenge, not an unknown tool ([#842](https://github.com/inite-ai/inite-brain-service/issues/842)) ([5630a81](https://github.com/inite-ai/inite-brain-service/commit/5630a81d3864964dac79659430f86f7b1ced4ccf))
* memory answers cost a fraction of the raw — read path fixed, focus by Adaptive-k on cross-encoder relevance, facts resolved against memory ([#828](https://github.com/inite-ai/inite-brain-service/issues/828)) ([#826](https://github.com/inite-ai/inite-brain-service/issues/826)) ([60e41ae](https://github.com/inite-ai/inite-brain-service/commit/60e41aeedbd8427e2204256a6e8bf75381a7d869))
* **observability:** request RED metrics, SLOs and burn-rate alerts ([#837](https://github.com/inite-ai/inite-brain-service/issues/837)) ([1c13c66](https://github.com/inite-ai/inite-brain-service/commit/1c13c66a8625d17e56327b81979105758a3ae408))
* **ops:** a two-node SurrealDB cluster rehearsed locally — recipe, verification and a proven copy from RocksDB ([#881](https://github.com/inite-ai/inite-brain-service/issues/881)) ([e65b338](https://github.com/inite-ai/inite-brain-service/commit/e65b33871d54ee766a9bf5c800957e68afecd094))
* **resolution:** a replaced relation closes like a replaced fact — edges go through fact resolution ([#849](https://github.com/inite-ai/inite-brain-service/issues/849)) ([0b7ebe0](https://github.com/inite-ai/inite-brain-service/commit/0b7ebe04e566dd061a39e599089e7453346f4727))
* **sdk:** retries with backoff and Retry-After, an Idempotency-Key on every write, RFC 9457 errors, contract types ([#845](https://github.com/inite-ai/inite-brain-service/issues/845)) ([045f21a](https://github.com/inite-ai/inite-brain-service/commit/045f21a5399d965d3224e58bcd35bf9716fe7033))
* **sources:** the MCP client follows the 2026-07-28 authorization rules ([#840](https://github.com/inite-ai/inite-brain-service/issues/840)) ([1b07506](https://github.com/inite-ai/inite-brain-service/commit/1b0750682f17f6aa64ff02a74dd00461fb5aefe7))
* **synthesize:** each cited sentence of an answer is checked against what it cites, and a contradicted one is removed ([#879](https://github.com/inite-ai/inite-brain-service/issues/879)) ([55d6a81](https://github.com/inite-ai/inite-brain-service/commit/55d6a81ada0d5b2a5ccbf51e970c1bc8f1b8400b))
* **synthesize:** thematic questions read the community summaries the dreams pass already builds ([#882](https://github.com/inite-ai/inite-brain-service/issues/882)) ([330201a](https://github.com/inite-ai/inite-brain-service/commit/330201ab12def4f723d89993923b0727e16277ee))
* **trust:** a contested value says how likely it is — truth discovery on the read side ([#852](https://github.com/inite-ai/inite-brain-service/issues/852)) ([a8ef990](https://github.com/inite-ai/inite-brain-service/commit/a8ef990d65b2b8fb80cc72e4efdcbb15b46d6db2))
* **trust:** truth discovery learns which source is probably right, and how reliable each one is (Dawid–Skene) ([#848](https://github.com/inite-ai/inite-brain-service/issues/848)) ([907a115](https://github.com/inite-ai/inite-brain-service/commit/907a1151daed6258494d37307672543fa91d2949))


### Bug Fixes

* **ci:** release-please runs again — the image call grants the signing scopes release-image asks for ([#888](https://github.com/inite-ai/inite-brain-service/issues/888)) ([aa3e5d1](https://github.com/inite-ai/inite-brain-service/commit/aa3e5d1e91a6801d0410963415dd3cb679ded75c))
* **clients:** a large sync waits out the rate limit, a directory is a directory, an abstention types as null ([#832](https://github.com/inite-ai/inite-brain-service/issues/832)) ([56be2a6](https://github.com/inite-ai/inite-brain-service/commit/56be2a6f2ef6f9342c98a98953ecc1f6e00ec471))
* **compaction:** a commit-time conflict retries instead of aborting the pass ([#844](https://github.com/inite-ai/inite-brain-service/issues/844)) ([f8c8bae](https://github.com/inite-ai/inite-brain-service/commit/f8c8bae5a7b25d291b520069be361e0455330e89))
* **deploy:** remove only this repo's own images, never host-wide ([a5b44c4](https://github.com/inite-ai/inite-brain-service/commit/a5b44c49ec81d945e39c512ec47ef339f2d30087))
* **deploy:** remove only this repo's own images, never host-wide ([6b4de30](https://github.com/inite-ai/inite-brain-service/commit/6b4de307251113cc8338696b6657af66c89e6e15))
* **derive:** the staging flip retries whole when a concurrent write aborts its commit ([#880](https://github.com/inite-ai/inite-brain-service/issues/880)) ([eefb37e](https://github.com/inite-ai/inite-brain-service/commit/eefb37ea7ce921c9966c5ffc8c47e802916a0624))
* **documents:** replaying a committed document with mode: async queues nothing ([#891](https://github.com/inite-ai/inite-brain-service/issues/891)) ([7e252ad](https://github.com/inite-ai/inite-brain-service/commit/7e252ade25bd640e56571b2a458c7a4dfa74eedb))
* **eval:** HaluMem reads happen at the session's own time, so sessions dated past the wall clock are not invisible ([#887](https://github.com/inite-ai/inite-brain-service/issues/887)) ([c1b5eb7](https://github.com/inite-ai/inite-brain-service/commit/c1b5eb701847bd43f00e17faca513ad1d3837f2d))
* **extraction:** a date the turn names, written as ISO inside a value, no longer reads as a misread number ([#893](https://github.com/inite-ai/inite-brain-service/issues/893)) ([a49d831](https://github.com/inite-ai/inite-brain-service/commit/a49d83108219999292f0a3c57962b74437ba7e1c))
* **extraction:** an open-vocabulary value is kept only when what was read supports it ([#851](https://github.com/inite-ai/inite-brain-service/issues/851)) ([5fe1b85](https://github.com/inite-ai/inite-brain-service/commit/5fe1b85ce9a1ab725021540bce53ed06a0127e38))
* **ingest:** the extractor sees the known entities a document names and the known facts its turn is about ([#883](https://github.com/inite-ai/inite-brain-service/issues/883)) ([6bc2c1a](https://github.com/inite-ai/inite-brain-service/commit/6bc2c1aeea8ca2a1442e7e89140be25484b12efd))
* **ingest:** the extractor's relevant known facts are found by the turn's distinct words ([#894](https://github.com/inite-ai/inite-brain-service/issues/894)) ([cd7612b](https://github.com/inite-ai/inite-brain-service/commit/cd7612bac3a15ea7c985e5f8610e7ae9f8e13bc4))
* **ingest:** two people who share a name stay two when no judge is there to tell them apart ([#867](https://github.com/inite-ai/inite-brain-service/issues/867)) ([187bc53](https://github.com/inite-ai/inite-brain-service/commit/187bc537be183e1140370652bf64c9aa2cc12625))
* **mcp:** synthesize and multi-hop evidence tells the agent how to see the rest with an argument they accept ([#885](https://github.com/inite-ai/inite-brain-service/issues/885)) ([b28d9b9](https://github.com/inite-ai/inite-brain-service/commit/b28d9b991be09b2da9a5db3c86cc168ef9c8ed2c))
* **plugin:** a session starts at once — recall answers from the last kept result and refreshes in the background ([#865](https://github.com/inite-ai/inite-brain-service/issues/865)) ([bb7f6fc](https://github.com/inite-ai/inite-brain-service/commit/bb7f6fce4e8fad50234e15ff327302483b72a3ea))
* **registry:** a paid pack is not free to read and paste back ([8fc353d](https://github.com/inite-ai/inite-brain-service/commit/8fc353d68d4af5529e395ca99062e597d04c8e35))
* **registry:** a paid pack is not free to read and paste back ([55275ec](https://github.com/inite-ai/inite-brain-service/commit/55275eca453bbbe9091cc172db9a74f6fbda5317))
* **registry:** naming the workspace survives a busy registry row ([#874](https://github.com/inite-ai/inite-brain-service/issues/874)) ([0176432](https://github.com/inite-ai/inite-brain-service/commit/0176432bf21e1800bcaa2ee16b05a1f9bcf8caa1))
* **retrieval:** the retired per-lane keys no longer flip an assistant-chat tenant into the dialogue verbatim mode ([#861](https://github.com/inite-ai/inite-brain-service/issues/861)) ([bfb88d1](https://github.com/inite-ai/inite-brain-service/commit/bfb88d13c4dd69cd6fbe4c07087df5817233f6a7))
* **scope:** seven read paths apply the per-user and per-team fences ([#831](https://github.com/inite-ai/inite-brain-service/issues/831)) ([cab4b51](https://github.com/inite-ai/inite-brain-service/commit/cab4b519a4de2cbca0b2d2abe6bce758483b4ebb))
* **security:** hardening from the 2026-10-31 audit — rate limits, egress, OAuth discovery, forget coverage ([#835](https://github.com/inite-ai/inite-brain-service/issues/835)) ([faf633a](https://github.com/inite-ai/inite-brain-service/commit/faf633a395c2929b85b1824a77d1f682db1d23d7))

## [2.6.0](https://github.com/inite-ai/inite-brain-service/compare/v2.5.1...v2.6.0) (2026-10-29)


### Features

* **deploy:** PDFs yield facts, weak language detections stop stamping, homoglyph names are logged ([#790](https://github.com/inite-ai/inite-brain-service/issues/790)) ([5ee96b1](https://github.com/inite-ai/inite-brain-service/commit/5ee96b159f31d3830187c4e784bc5acbe763ba17))
* **eval:** batteries price their quality — every model token counted, a small drift bought with a multiple of economy wins ([#805](https://github.com/inite-ai/inite-brain-service/issues/805)) ([8b5d394](https://github.com/inite-ai/inite-brain-service/commit/8b5d394c1af0d8aeff6eab6f4d0f3662f7917874))
* **harness:** harness mode — the connected agent does every model reading, the server spends no key ([#820](https://github.com/inite-ai/inite-brain-service/issues/820)) ([9178f1c](https://github.com/inite-ai/inite-brain-service/commit/9178f1cf8547c9198c7e4ff044c92245509a5d10))


### Bug Fixes

* **deps:** raise five override floors past their advisories (17 Dependabot alerts) ([#813](https://github.com/inite-ai/inite-brain-service/issues/813)) ([065393d](https://github.com/inite-ai/inite-brain-service/commit/065393dfb17213dad13513337cdd897a604eb0d7))
* **deps:** systeminformation ≥5.33.16 via override (GHSA-3f7j-7jwc-fxfj) ([#811](https://github.com/inite-ai/inite-brain-service/issues/811)) ([0cd17d1](https://github.com/inite-ai/inite-brain-service/commit/0cd17d17b4f6b312cf1f7343fae452bc059ecca6))
* **dreams:** read driver datetimes as ISO — the nightly job failed whole on the first competing pair ([#814](https://github.com/inite-ai/inite-brain-service/issues/814)) ([0c171d1](https://github.com/inite-ai/inite-brain-service/commit/0c171d19b2642891adc0c7037ec024722490723b))
* **eval:** the nightly judge sees who a fact is about and when, and knows both refusal phrasings ([#792](https://github.com/inite-ai/inite-brain-service/issues/792)) ([e8bd445](https://github.com/inite-ai/inite-brain-service/commit/e8bd445ad1860d26d1a4acb107a04a4e04760f07))
* **eval:** the temporal false-premise scenario owns its entity; Anya Kovac no longer collapses into Anya Volkov ([#806](https://github.com/inite-ai/inite-brain-service/issues/806)) ([ba4a058](https://github.com/inite-ai/inite-brain-service/commit/ba4a058892eca7f281f5e372915c052da40f1c9a))
* **extraction:** a failed pattern upsert logs a count, not the user's words ([#804](https://github.com/inite-ai/inite-brain-service/issues/804)) ([d044121](https://github.com/inite-ai/inite-brain-service/commit/d0441212148c89b47f449dea6fd7285a83746df7))
* **extraction:** a provider refusal keeps its status, so a dry key does not halve groups into a retry storm ([#818](https://github.com/inite-ai/inite-brain-service/issues/818)) ([c2fe8ea](https://github.com/inite-ai/inite-brain-service/commit/c2fe8eaa30364e3dfa8ebaea49f874ae0b52e69a))
* **hnsw:** a tenant migrated during boot gets its indexes, and a provider switch rebuilds them at the new width ([#822](https://github.com/inite-ai/inite-brain-service/issues/822)) ([5598325](https://github.com/inite-ai/inite-brain-service/commit/5598325b3741e90f3dafa973ee65486ab033803d))
* **ingest:** same-named different people stay two entities — exact-name rungs ask whether the facts contradict ([#821](https://github.com/inite-ai/inite-brain-service/issues/821)) ([0d36161](https://github.com/inite-ai/inite-brain-service/commit/0d3616169ae8d6025cd448189b658885df29b386))
* **landing:** admin BFF fails closed on a refused exchange; session tokens pin the issuer ([#802](https://github.com/inite-ai/inite-brain-service/issues/802)) ([19ded75](https://github.com/inite-ai/inite-brain-service/commit/19ded75a72ce582fe4fb7c5654df641d0f21e2c6))
* **multi-hop:** the planner asks gpt-6-luna without a temperature — every plan since [#617](https://github.com/inite-ai/inite-brain-service/issues/617) was a 400 ([#809](https://github.com/inite-ai/inite-brain-service/issues/809)) ([44a1deb](https://github.com/inite-ai/inite-brain-service/commit/44a1deb2da8bdb1216070ddcbae99dba74c8a458))
* **security:** close the open code-scanning alerts — webhook query as a Map, pinned actions, a locked mcpb build, dead locals ([#812](https://github.com/inite-ai/inite-brain-service/issues/812)) ([1cb93b8](https://github.com/inite-ai/inite-brain-service/commit/1cb93b8605d31c1a7ca470daea79cbf7fe383c08))


### Performance Improvements

* **background:** unchanged scenes keep their enrichment; nightly judges stop re-asking pairs they already answered ([#808](https://github.com/inite-ai/inite-brain-service/issues/808)) ([45bc1e5](https://github.com/inite-ai/inite-brain-service/commit/45bc1e54eafb53eb7f6941db9ae7676225d7d66c))
* **extraction:** stop paying twice for the same read — staging and provider failures are not halved, flex shortages do not fail over at full price ([#807](https://github.com/inite-ai/inite-brain-service/issues/807)) ([27ad210](https://github.com/inite-ai/inite-brain-service/commit/27ad210fcb28a2646c1ece0c1a028a5b7cae5f1d))
* **read:** cheaper answers — one rerank call, one zoom, capped quotes and L3, cache-friendly audits, compact MCP JSON ([#810](https://github.com/inite-ai/inite-brain-service/issues/810)) ([a593569](https://github.com/inite-ai/inite-brain-service/commit/a5935692517fedf7ba38ce908a915c7f984311fc))

## [2.5.1](https://github.com/inite-ai/inite-brain-service/compare/v2.5.0...v2.5.1) (2026-10-27)


### Bug Fixes

* **extraction:** a flex-tier call gets minutes, not 30 s; a failed group is read in halves ([#786](https://github.com/inite-ai/inite-brain-service/issues/786)) ([fc52e59](https://github.com/inite-ai/inite-brain-service/commit/fc52e597482e75567f9b90d7d81c5467e09808c4))
* **relationship:** an answered guess leaves `open`; batteries read negations and report ranges ([#785](https://github.com/inite-ai/inite-brain-service/issues/785)) ([7405db5](https://github.com/inite-ai/inite-brain-service/commit/7405db5cea7ce48accc7eeae4f498b5f310a6b10))
* **security:** the CodeQL findings in shipped code are fixed, not carried ([#782](https://github.com/inite-ai/inite-brain-service/issues/782)) ([d233fdd](https://github.com/inite-ai/inite-brain-service/commit/d233fdd0d8e56dcfe14685414032af7aaa33013c))

## [2.5.0](https://github.com/inite-ai/inite-brain-service/compare/v2.4.0...v2.5.0) (2026-10-27)


### Features

* **auth:** the membership plane — an org connection mirrors its source's ACL, and a group becomes a scope tag (W5, G6 steps 3–5) ([#669](https://github.com/inite-ai/inite-brain-service/issues/669)) ([c2e0828](https://github.com/inite-ai/inite-brain-service/commit/c2e082834496551b63c604f0cf8d584fc1f115ae))
* **examples:** a runnable TypeScript SDK quickstart ([#750](https://github.com/inite-ai/inite-brain-service/issues/750)) ([#781](https://github.com/inite-ai/inite-brain-service/issues/781)) ([912f0c2](https://github.com/inite-ai/inite-brain-service/commit/912f0c2cfded76ea14c01b2f36ec9684384d8475))
* **extraction:** read on demand — triage, depth, promotion and ACT-R activation ([#714](https://github.com/inite-ai/inite-brain-service/issues/714)) ([52fb87d](https://github.com/inite-ai/inite-brain-service/commit/52fb87d999fd44d6fb330225bcdf410503b38e16))
* Nest 12 on Node 24 ([#779](https://github.com/inite-ai/inite-brain-service/issues/779)) ([d4d72d0](https://github.com/inite-ai/inite-brain-service/commit/d4d72d05289055617b1ba72d26f5b804b3f3f250))
* **source-plane:** progressive indexing, and the quality tier of document text (W6) ([#670](https://github.com/inite-ai/inite-brain-service/issues/670)) ([87d8320](https://github.com/inite-ai/inite-brain-service/commit/87d8320a6ed74a3adec881ce997f9c4cc992813e))
* **source-plane:** the linked lane — a source that keeps its own index is asked, not copied (W7) ([#671](https://github.com/inite-ai/inite-brain-service/issues/671)) ([03f1c68](https://github.com/inite-ai/inite-brain-service/commit/03f1c684326b12560345e22a1ac98d8ab45d4bb6))
* **source-plane:** the other forge — a GitLab project over the v4 API, its issues and merge requests as conversations (W4.9) ([#667](https://github.com/inite-ai/inite-brain-service/issues/667)) ([b9e8f04](https://github.com/inite-ai/inite-brain-service/commit/b9e8f047d4397bcfe1241e8c743c047978f4e1a2))
* the relationship layer and trust circles, step 1 ([#766](https://github.com/inite-ai/inite-brain-service/issues/766)) ([2bd98c3](https://github.com/inite-ai/inite-brain-service/commit/2bd98c3d2ecec41d02ed8b97b322f89d6e1bc7f6))


### Bug Fixes

* **ci:** the client publish workflow runs — one pnpm version, from packageManager ([#751](https://github.com/inite-ai/inite-brain-service/issues/751)) ([bff99f6](https://github.com/inite-ai/inite-brain-service/commit/bff99f6781a4c0b86b5aa3f6adbb2820bb5c909f))
* **deps:** clear the three high advisories that turned every CI run red ([#767](https://github.com/inite-ai/inite-brain-service/issues/767)) ([7624402](https://github.com/inite-ai/inite-brain-service/commit/762440213f6324363ec7682aac67493c36c4e687))
* **deps:** main installs and boots again — lockfile duplicates and the OpenTelemetry core cap ([#776](https://github.com/inite-ai/inite-brain-service/issues/776)) ([4a2197d](https://github.com/inite-ai/inite-brain-service/commit/4a2197dba4078ae040323655ae642e50ac894f35))
* **release:** the version bump reaches the landing copy of the openapi document ([#742](https://github.com/inite-ai/inite-brain-service/issues/742)) ([f66e079](https://github.com/inite-ai/inite-brain-service/commit/f66e0797d0806ac0a36a543ab91bd5c5ef60ffd2))

## [2.4.0](https://github.com/inite-ai/inite-brain-service/compare/v2.3.0...v2.4.0) (2026-10-16)


### Features

* **admin:** configuration the operator can actually reach ([#666](https://github.com/inite-ai/inite-brain-service/issues/666)) ([9e17357](https://github.com/inite-ai/inite-brain-service/commit/9e173577223f3b5aab6c3d7513cbe1de56028e05))
* brain natively in Claude — directory-ready connector, Claude Code mod, Desktop extension ([#732](https://github.com/inite-ai/inite-brain-service/issues/732)) ([a141292](https://github.com/inite-ai/inite-brain-service/commit/a1412926d8b3af316fbda2545cfb8c0c3decdd89))
* **deploy:** the source plane is switched on where it runs ([#663](https://github.com/inite-ai/inite-brain-service/issues/663)) ([d3cbd5b](https://github.com/inite-ai/inite-brain-service/commit/d3cbd5b5368059063646898f935445d1470b020c))
* **docker:** release images for linux/arm64 ([#740](https://github.com/inite-ai/inite-brain-service/issues/740)) ([435afb5](https://github.com/inite-ai/inite-brain-service/commit/435afb5463d00de6e1dd2411689f19979bea1485))
* **documents:** a new extraction contract re-reads the stored documents ([#686](https://github.com/inite-ai/inite-brain-service/issues/686)) ([761ab91](https://github.com/inite-ai/inite-brain-service/commit/761ab917b7984e7b3dd86ae58f8017850df668c0))
* **documents:** D1 triage in shadow, durable relearn, extraction read metrics ([#700](https://github.com/inite-ai/inite-brain-service/issues/700)) ([6fd3e99](https://github.com/inite-ai/inite-brain-service/commit/6fd3e99577b1d70974e3e2575b1a69c7db30a02a))
* **documents:** raw-first ingest — remember at once, extract in the background ([#698](https://github.com/inite-ai/inite-brain-service/issues/698)) ([5ff3064](https://github.com/inite-ai/inite-brain-service/commit/5ff30640832a257934f9b7de16cb332fb77bcbbe))
* **embedder:** bge-m3 served over HTTP first, the local model as its fallback ([#672](https://github.com/inite-ai/inite-brain-service/issues/672)) ([0dd01ea](https://github.com/inite-ai/inite-brain-service/commit/0dd01ea35f864cfcc4a1bf76ddc9687f7d913b2e))
* **extractor:** every extracted fact is checked against the text it came from ([#673](https://github.com/inite-ai/inite-brain-service/issues/673)) ([fb3c1a5](https://github.com/inite-ai/inite-brain-service/commit/fb3c1a5b005deded15a19a5f348dc42530a36d70))
* **facts:** a fact can say when it stopped holding ([#690](https://github.com/inite-ai/inite-brain-service/issues/690)) ([d19a0f6](https://github.com/inite-ai/inite-brain-service/commit/d19a0f6cc56ed25dde5dc2aa990a3bd2aca6715b))
* **fovea:** memory relearns from the answers it had to read raw ([#681](https://github.com/inite-ai/inite-brain-service/issues/681)) ([3a33d22](https://github.com/inite-ai/inite-brain-service/commit/3a33d2239bbc0fbb932f3bdff042644899e225d9))
* **graph:** relations hold for a period — edges are bitemporal ([#685](https://github.com/inite-ai/inite-brain-service/issues/685)) ([0b86c6f](https://github.com/inite-ai/inite-brain-service/commit/0b86c6fb1e8f127915cd3227dd9bddd87882ecc2))
* **landing:** a privacy policy for the hosted service, at /privacy ([#735](https://github.com/inite-ai/inite-brain-service/issues/735)) ([c20dd8f](https://github.com/inite-ai/inite-brain-service/commit/c20dd8fe75ebe74e957d938c150c353d50dfb00c))
* **llm:** chat completions fail over to a second provider ([#691](https://github.com/inite-ai/inite-brain-service/issues/691)) ([cb87bc2](https://github.com/inite-ai/inite-brain-service/commit/cb87bc2b034fe2fa314a71e2ece56a144c76d18a))
* **memory:** a temporary state carries when it is expected to be over ([#687](https://github.com/inite-ai/inite-brain-service/issues/687)) ([7986f5c](https://github.com/inite-ai/inite-brain-service/commit/7986f5c864fc941ae0a5f0d30005943578861c06))
* **plugin:** sign in with your INITE account — the MCP server uses OAuth, the key becomes optional ([#738](https://github.com/inite-ai/inite-brain-service/issues/738)) ([3b46409](https://github.com/inite-ai/inite-brain-service/commit/3b46409eafcbce79bc25a33aac96b03da1c21d42))
* **registry:** list the OAuth endpoint first, and deprecate the versions it supersedes ([#739](https://github.com/inite-ai/inite-brain-service/issues/739)) ([7a62a1e](https://github.com/inite-ai/inite-brain-service/commit/7a62a1e813f2889e25fe3516fc1eca2a29dce66b))


### Bug Fixes

* **answer-cache:** only an answer that answers is kept ([#678](https://github.com/inite-ai/inite-brain-service/issues/678)) ([1e33535](https://github.com/inite-ai/inite-brain-service/commit/1e335356b262254c49a941ec63dbba2cb380b759))
* **auth:** accept every token the auth-service issues for brain, and nothing else ([#741](https://github.com/inite-ai/inite-brain-service/issues/741)) ([a9663a4](https://github.com/inite-ai/inite-brain-service/commit/a9663a434fc28c6b8e0c7915c29d627515db2d46))
* **ci:** the client publish workflow parses again, and every workflow is checked ([#665](https://github.com/inite-ai/inite-brain-service/issues/665)) ([37634e4](https://github.com/inite-ai/inite-brain-service/commit/37634e400a5fe08edd7fff588a555a137a70c51b))
* **communities:** the nightly dreams job no longer fails on a cluster with nothing to summarise ([#679](https://github.com/inite-ai/inite-brain-service/issues/679)) ([fed937c](https://github.com/inite-ai/inite-brain-service/commit/fed937c80065f5d7e6d12e5256acfb583eb717d3))
* **deploy:** smoke waits for the load balancer to route to the new replica ([#693](https://github.com/inite-ai/inite-brain-service/issues/693)) ([a388423](https://github.com/inite-ai/inite-brain-service/commit/a388423b10f0739dc8be951eb45c9a36ff51e0bf))
* **documents:** a contract re-read survives a provider outage ([#695](https://github.com/inite-ai/inite-brain-service/issues/695)) ([2ee87ef](https://github.com/inite-ai/inite-brain-service/commit/2ee87efff6f47011bd1524267954e866e1c3bacb))
* **documents:** a pass reads its groups concurrently and survives a commit conflict ([#701](https://github.com/inite-ai/inite-brain-service/issues/701)) ([eaa398d](https://github.com/inite-ai/inite-brain-service/commit/eaa398d1b9c955079da1463148821e3c88f5760d))
* **documents:** documents stored before [#676](https://github.com/inite-ai/inite-brain-service/issues/676) get their raw turns; the episodes API reads a user token's own turns ([#677](https://github.com/inite-ai/inite-brain-service/issues/677)) ([749d169](https://github.com/inite-ai/inite-brain-service/commit/749d16948f8e0af4c192e6659497ca51f4fbf137))
* **documents:** one extraction pass per tenant; a drain reads to the end ([#704](https://github.com/inite-ai/inite-brain-service/issues/704)) ([d085a89](https://github.com/inite-ai/inite-brain-service/commit/d085a899fa07b1efa574ad7bb8146edd68c54d53))
* **documents:** one memory scope is read in the order it was told ([#703](https://github.com/inite-ai/inite-brain-service/issues/703)) ([d7580cd](https://github.com/inite-ai/inite-brain-service/commit/d7580cde6af36bb2072e0bdbe6733fb959627469))
* **dreams:** the nightly passes that judge facts sweep every memory slice ([#680](https://github.com/inite-ai/inite-brain-service/issues/680)) ([26825f5](https://github.com/inite-ai/inite-brain-service/commit/26825f51ecbe00c5f4169e613f3606dc65f381c7))
* **entities:** a relative named by role is the speaker's own ([#689](https://github.com/inite-ai/inite-brain-service/issues/689)) ([d8896c7](https://github.com/inite-ai/inite-brain-service/commit/d8896c7d3f822d967660be804f117b9ac622dbd5))
* **extraction:** a reminder is a task, not a standing instruction ([#694](https://github.com/inite-ai/inite-brain-service/issues/694)) ([672c303](https://github.com/inite-ai/inite-brain-service/commit/672c303cc3359937126532b6dbde156c1f719f35))
* **extraction:** the document check reads relations too ([#708](https://github.com/inite-ai/inite-brain-service/issues/708)) ([a567f69](https://github.com/inite-ai/inite-brain-service/commit/a567f6960c031b916549699fec7b89423c650d1e))
* **extraction:** the output allowance grows with what the call reads ([#702](https://github.com/inite-ai/inite-brain-service/issues/702)) ([a8cde85](https://github.com/inite-ai/inite-brain-service/commit/a8cde855fc29fad1156b1c47152acbd84313178e))
* **extractor:** a dialogue value is self-contained, not the speaker's "my" ([#696](https://github.com/inite-ai/inite-brain-service/issues/696)) ([7047d61](https://github.com/inite-ai/inite-brain-service/commit/7047d61d7a7a3006d73ef7aa7aaf8b6d7fae32b5))
* **fovea:** a document keeps its raw text, and memory reads it before saying it does not know ([#676](https://github.com/inite-ai/inite-brain-service/issues/676)) ([bc34bd0](https://github.com/inite-ai/inite-brain-service/commit/bc34bd034cdf6852fbc1ed0910ac9e241e4945be))
* **fovea:** questions reach the raw turns that answer them ([#683](https://github.com/inite-ai/inite-brain-service/issues/683)) ([b684cd1](https://github.com/inite-ai/inite-brain-service/commit/b684cd12d26bcf492b5d37cfc15307a7fd22349f))
* **ingest:** a stated day that is the day it was said starts at the turn ([#707](https://github.com/inite-ai/inite-brain-service/issues/707)) ([80a6c89](https://github.com/inite-ai/inite-brain-service/commit/80a6c89db622761fdfb54c3fe1f2a692ed7a2e64))
* **llm:** fail over on the quota refusal OpenAI actually sends ([#692](https://github.com/inite-ai/inite-brain-service/issues/692)) ([8c58074](https://github.com/inite-ai/inite-brain-service/commit/8c580745c50f0b862fa9d4798af1dac786175506))
* **mcp:** tool descriptions say what a tool does, not what the model should do ([#736](https://github.com/inite-ai/inite-brain-service/issues/736)) ([ab00258](https://github.com/inite-ai/inite-brain-service/commit/ab00258539cf44994730fe858dcf456b2c536db4))
* **plugin:** ready for the directory — no duplicate hooks file, an icon, and what leaves the machine ([#737](https://github.com/inite-ai/inite-brain-service/issues/737)) ([19174d2](https://github.com/inite-ai/inite-brain-service/commit/19174d25fdd13b6980d2122892a57ed7d4e2e50f))
* **read:** a user's token reads its own memory on the profile, why and memory_diff ([#674](https://github.com/inite-ai/inite-brain-service/issues/674)) ([d85cbe2](https://github.com/inite-ai/inite-brain-service/commit/d85cbe2e2fe15483e75c78eff5af034b98e623ee))
* **synthesize:** a refine round that abstains no longer replaces round 1's answer ([#675](https://github.com/inite-ai/inite-brain-service/issues/675)) ([26e16c3](https://github.com/inite-ai/inite-brain-service/commit/26e16c332b89afc1bc08f7c4f0349fdb5a2bcde5))
* **synthesize:** an answer that says the data does not say is not an answer ([#682](https://github.com/inite-ai/inite-brain-service/issues/682)) ([844a735](https://github.com/inite-ai/inite-brain-service/commit/844a73547d161e1f1f2a055a7b74d037ea439298))
* **synthesize:** the raw path reads the working memory too ([#699](https://github.com/inite-ai/inite-brain-service/issues/699)) ([cf24ec3](https://github.com/inite-ai/inite-brain-service/commit/cf24ec3e616460ea81fb9144bf625a39bdf552f5))
* **test:** the storage contract runs against an S3 surface we can still pull ([#668](https://github.com/inite-ai/inite-brain-service/issues/668)) ([6ed32e4](https://github.com/inite-ai/inite-brain-service/commit/6ed32e462e7d097ad723c9b3b162a7e60eda2975))
* **verifier:** evidence about a similar subject does not answer the question ([#706](https://github.com/inite-ai/inite-brain-service/issues/706)) ([f6cfeba](https://github.com/inite-ai/inite-brain-service/commit/f6cfebab010462fe53619dfae9cc00c9b0cd0ce0))


### Performance Improvements

* **commit:** the judge is asked for a document's mentions at once ([#705](https://github.com/inite-ai/inite-brain-service/issues/705)) ([4314558](https://github.com/inite-ai/inite-brain-service/commit/43145588c3c00dc6df158bc9ae6d7fcd9f84b771))

## [2.3.0](https://github.com/inite-ai/inite-brain-service/compare/v2.2.0...v2.3.0) (2026-09-24)


### Features

* **admin:** provision HNSW indexes for every tenant, and record which ones have them ([#512](https://github.com/inite-ai/inite-brain-service/issues/512)) ([881d9de](https://github.com/inite-ai/inite-brain-service/commit/881d9debfcd61a2fa2cb4033ee3c3e3335852e13))
* **ai:** every chat call runs on the current-generation cost tier, through the one reasoning guard ([#617](https://github.com/inite-ai/inite-brain-service/issues/617)) ([0434315](https://github.com/inite-ai/inite-brain-service/commit/0434315d07b358a9d1448f433f3991da89490bc5))
* **ai:** the engine moves to gpt-6-luna, the audit stays behind — and a decision plane for the calls that decide ([#659](https://github.com/inite-ai/inite-brain-service/issues/659)) ([b118eec](https://github.com/inite-ai/inite-brain-service/commit/b118eecf1f8054a1a8149b5e384d07e0ea055e3c))
* **batch:** one terminal status for batch operations, failed keys, retry-only-failed ([#551](https://github.com/inite-ai/inite-brain-service/issues/551)) ([3acec3b](https://github.com/inite-ai/inite-brain-service/commit/3acec3b7a6fe2c6179edca33f0084184158be334))
* **config:** finished surfaces stop shipping switched off ([#582](https://github.com/inite-ai/inite-brain-service/issues/582)) ([509bd3f](https://github.com/inite-ai/inite-brain-service/commit/509bd3fe54a4746a4b838466cad3f0b18a0845a1))
* **conveyor:** declare the assembled conveyor in code, and let an MCP client talk before it has a key ([#603](https://github.com/inite-ai/inite-brain-service/issues/603)) ([8e7c225](https://github.com/inite-ai/inite-brain-service/commit/8e7c225f5c4872375f7edac745ade410783cb63d))
* **deploy:** run the service as N replicas, and make one run at a time own the deploy transaction ([#559](https://github.com/inite-ai/inite-brain-service/issues/559)) ([95a2861](https://github.com/inite-ai/inite-brain-service/commit/95a28615d703a822dcbe241c8356848ee6544ada))
* **distribution:** install brain anywhere, and make memory happen without asking the model ([#570](https://github.com/inite-ai/inite-brain-service/issues/570)) ([1764b2a](https://github.com/inite-ai/inite-brain-service/commit/1764b2aa31c88d86071f55aed4e4c06894ab4ec9))
* **eval:** eval:evidence — mechanical battery over the evidence plane ([#499](https://github.com/inite-ai/inite-brain-service/issues/499)) ([8d78586](https://github.com/inite-ai/inite-brain-service/commit/8d78586cc129fd335456d25769fbdbd344fd2e0e))
* **evidence:** blob upload surface with scan and broker dispatch ([#471](https://github.com/inite-ai/inite-brain-service/issues/471)) ([22d70fe](https://github.com/inite-ai/inite-brain-service/commit/22d70fe9e8d97459f07a47d9f3b976f20f59b9e8))
* **evidence:** bridge a document asset's extracted text into the document pipeline ([#606](https://github.com/inite-ai/inite-brain-service/issues/606)) ([f0cc6ce](https://github.com/inite-ai/inite-brain-service/commit/f0cc6cee3e6359370f17c1638d72a7519384064a))
* **evidence:** fragment-bearing processor outputs + representation embeddings ([#468](https://github.com/inite-ai/inite-brain-service/issues/468)) ([94eee29](https://github.com/inite-ai/inite-brain-service/commit/94eee293996e6f064a24e102520bb1b9bd47b6cb))
* **evidence:** give evidence blobs a shared object store, so a read does not depend on which replica took the upload ([#555](https://github.com/inite-ai/inite-brain-service/issues/555)) ([fa65537](https://github.com/inite-ai/inite-brain-service/commit/fa655371e8a68afa68e2a035d57f337dc867cad7))
* **evidence:** grant and revoke HTTP surface ([#479](https://github.com/inite-ai/inite-brain-service/issues/479)) ([7004fc8](https://github.com/inite-ai/inite-brain-service/commit/7004fc8b91f40364c8ce08445c86e9f521ddc78f))
* **evidence:** local OCR adapter — images become readable memory ([#482](https://github.com/inite-ai/inite-brain-service/issues/482)) ([fc0dcc7](https://github.com/inite-ai/inite-brain-service/commit/fc0dcc72443362d25b2cadab9dcff6569c4f1097))
* **evidence:** orphan blob garbage collection ([#481](https://github.com/inite-ai/inite-brain-service/issues/481)) ([a803c44](https://github.com/inite-ai/inite-brain-service/commit/a803c44737a8b05299e5372560fc16bcb39a3313))
* **evidence:** real image-metadata and document-text processor adapters ([#476](https://github.com/inite-ai/inite-brain-service/issues/476)) ([71b6698](https://github.com/inite-ai/inite-brain-service/commit/71b6698f210d298f666cfa8f85080d70d5e2ae48))
* **extraction:** the extractor reads the memory — pins known entities, closes replaced facts, resolves dates; relations citable; revision round on partial verdicts ([#630](https://github.com/inite-ai/inite-brain-service/issues/630)) ([cc7770f](https://github.com/inite-ai/inite-brain-service/commit/cc7770fd816f73814dcdc73b1b5180d6b93a0470))
* **extractor:** three self-consistency samples per extraction by default — the write is the one stochastic step never re-run ([#651](https://github.com/inite-ai/inite-brain-service/issues/651)) ([ec84601](https://github.com/inite-ai/inite-brain-service/commit/ec84601ed4f68c7d105111f002b57f33445a60bb))
* **identity:** the user's name is memory, not a claim — it follows the name fact; the asker's own lines are headed "you"; the memory says when it has no name yet ([#643](https://github.com/inite-ai/inite-brain-service/issues/643)) ([aefaf32](https://github.com/inite-ai/inite-brain-service/commit/aefaf32326089cb2e7f27afafc6b78a13ee791a9))
* **indexers:** operator view of installed indexers and run health ([#495](https://github.com/inite-ai/inite-brain-service/issues/495)) ([b85705e](https://github.com/inite-ai/inite-brain-service/commit/b85705e9be0eefb79d109172cbe92d27e2732463))
* **indexers:** reference code-repository indexer for the code_memory pack ([#496](https://github.com/inite-ai/inite-brain-service/issues/496)) ([f1a63a3](https://github.com/inite-ai/inite-brain-service/commit/f1a63a32220e1643a1d74aa91c7ca783329fb779))
* **indexers:** source-version stamps and drift-based staleness for derivable facts ([#497](https://github.com/inite-ai/inite-brain-service/issues/497)) ([41171b6](https://github.com/inite-ai/inite-brain-service/commit/41171b6df08b7f3b6e8a9aba6d0d9fbbcd49bed3))
* **ingest:** make the first write two lines, and stop the ingest docs describing an API that does not exist ([#571](https://github.com/inite-ai/inite-brain-service/issues/571)) ([55a281b](https://github.com/inite-ai/inite-brain-service/commit/55a281b76208838f79441cb96142c0bd8f612b99))
* **install:** one click where one click exists, one command where it does not ([#579](https://github.com/inite-ai/inite-brain-service/issues/579)) ([d2ea697](https://github.com/inite-ai/inite-brain-service/commit/d2ea6972e4cdc4f1b7801e6e25e85cb71eef66cb))
* **landing:** explain architecture, Domain Packs and agent onboarding ([#467](https://github.com/inite-ai/inite-brain-service/issues/467)) ([1961e9a](https://github.com/inite-ai/inite-brain-service/commit/1961e9a7b0b3a51cb090733ec3800b9a6da88c43))
* **landing:** say what is broken, whose the memory is, and what is plainly true ([#581](https://github.com/inite-ai/inite-brain-service/issues/581)) ([f975bc2](https://github.com/inite-ai/inite-brain-service/commit/f975bc2b01191e46d9ee38a14e55c986ccdb0657))
* **mcp:** a ChatGPT connector facade, and the deep link that makes its citations real ([#574](https://github.com/inite-ai/inite-brain-service/issues/574)) ([4cc07c2](https://github.com/inite-ai/inite-brain-service/commit/4cc07c2998c83122f11679086553881ac4eecbc5))
* **mcp:** tool profiles, and stop paying 200 tokens per datetime argument ([#572](https://github.com/inite-ai/inite-brain-service/issues/572)) ([7319dbe](https://github.com/inite-ai/inite-brain-service/commit/7319dbedf973a95059d29c68960b4805e3cdea32))
* **memory-files:** back Anthropic's memory tool with brain instead of a directory ([#573](https://github.com/inite-ai/inite-brain-service/issues/573)) ([9ba7875](https://github.com/inite-ai/inite-brain-service/commit/9ba78751624d63fd38a5e007ec1f1ea3a7e35d20))
* **monitoring:** capability probes — an active signal for the capability that dies while /health stays green ([#511](https://github.com/inite-ai/inite-brain-service/issues/511)) ([b5d93f5](https://github.com/inite-ai/inite-brain-service/commit/b5d93f5a1c5dc62a69b20364be2675fc17bb27a1))
* **multilingual:** Tier 0 live — script-independent names, ICU dates, evidence for the judge, relations as evidence ([#604](https://github.com/inite-ai/inite-brain-service/issues/604)) ([3bd37cc](https://github.com/inite-ai/inite-brain-service/commit/3bd37ccc18eb39a98baab40163ad7912bec646b9))
* **outcomes:** give the decision stream a reader, and switch capture on ([#586](https://github.com/inite-ai/inite-brain-service/issues/586)) ([3d8d206](https://github.com/inite-ai/inite-brain-service/commit/3d8d2069de30d28fd958b27c4847fd75a6e46fad))
* **packs:** capture-path producer for pack memory projections ([#469](https://github.com/inite-ai/inite-brain-service/issues/469)) ([6740c06](https://github.com/inite-ai/inite-brain-service/commit/6740c060f691e1a7db67b7b74273ad8abd93112b))
* **packs:** media contracts — modalities, processors and raw-evidence policy for all packs ([#470](https://github.com/inite-ai/inite-brain-service/issues/470)) ([8db3746](https://github.com/inite-ai/inite-brain-service/commit/8db374650c4531728bfba09328f4f2c12e19c7cf))
* **packs:** pack-projected state deltas reach belief promotion ([#472](https://github.com/inite-ai/inite-brain-service/issues/472)) ([cff093a](https://github.com/inite-ai/inite-brain-service/commit/cff093a934800cff420758d5a8a0a3f4f5651b00))
* **registry:** classify a coined predicate's cardinality instead of assuming append_only ([#592](https://github.com/inite-ai/inite-brain-service/issues/592)) ([09dfab2](https://github.com/inite-ai/inite-brain-service/commit/09dfab2312a957ab604a0dc1e8981752e5db338c))
* **scenes:** gist embeddings and resolved entity links ([#480](https://github.com/inite-ai/inite-brain-service/issues/480)) ([5ae89ef](https://github.com/inite-ai/inite-brain-service/commit/5ae89ef3ef5868a268667e8b7b63cfb398811e8a))
* **scenes:** memory-value promotion gate and namespaced baselineRef ([#478](https://github.com/inite-ai/inite-brain-service/issues/478)) ([37a34c5](https://github.com/inite-ai/inite-brain-service/commit/37a34c5ab33385efe682544b76e17847c94046ec))
* **scenes:** prediction baseline — measured surprise instead of guessed saliency ([#473](https://github.com/inite-ai/inite-brain-service/issues/473)) ([747ab9b](https://github.com/inite-ai/inite-brain-service/commit/747ab9b8d1976f05a18fc4126d164f251f5f0dbb))
* **scenes:** scene serving lane — the first read consumer of the episodic plane ([#475](https://github.com/inite-ai/inite-brain-service/issues/475)) ([c3c92b8](https://github.com/inite-ai/inite-brain-service/commit/c3c92b8f5b925bc3e78faa98068c3cfc4f1e4bc3))
* **scenes:** scheduled maintenance, dirty-conversation trigger and scene metrics ([#474](https://github.com/inite-ai/inite-brain-service/issues/474)) ([15b3009](https://github.com/inite-ai/inite-brain-service/commit/15b3009fedf760f4b25558bd2b50daeec7fb0558))
* **scenes:** the episodic plane gets a reader — a scene read API, a Memory page, and a pass that runs while the user is still there ([#618](https://github.com/inite-ai/inite-brain-service/issues/618)) ([b6e9712](https://github.com/inite-ai/inite-brain-service/commit/b6e97128d7f1269ed3273ea9d5dbf857f65f3d43))
* **sdk:** @inite/brain — a typed client, framework tools, and a LangGraph-shaped store ([#576](https://github.com/inite-ai/inite-brain-service/issues/576)) ([3162343](https://github.com/inite-ai/inite-brain-service/commit/3162343a25aafbe2e741fbe73fad5c2554ba869a))
* self-serve keys, tenant-less /mcp, and the onboarding tools that follow a connection ([#568](https://github.com/inite-ai/inite-brain-service/issues/568)) ([45bef1e](https://github.com/inite-ai/inite-brain-service/commit/45bef1e6df03698a82e50a68937439a697bec308))
* **source-plane:** sources become memory — files, web, MCP, the local agent, CRM records, cloud drives, wikis, mail, chat and the forge (W0–W4.8) ([#658](https://github.com/inite-ai/inite-brain-service/issues/658)) ([f46e038](https://github.com/inite-ai/inite-brain-service/commit/f46e038fa424e468075d845142bf4c5a4699e7f8))


### Bug Fixes

* **admin:** anchor an SSE stream's cursor where the subscription began ([#567](https://github.com/inite-ai/inite-brain-service/issues/567)) ([a6f7cba](https://github.com/inite-ai/inite-brain-service/commit/a6f7cba3bf5ecbefd64cb627f6a1b9ce6cdc38de))
* **admin:** build HNSW indexes CONCURRENTLY, and stop assuming an index that exists is an index that works ([#507](https://github.com/inite-ai/inite-brain-service/issues/507)) ([e6edc1b](https://github.com/inite-ai/inite-brain-service/commit/e6edc1bc3e765d6d6ff351cb6235638ca06b486a))
* **admin:** mask EVIDENCE_SIGNED_URL_SECRET in the config inspector ([#500](https://github.com/inite-ai/inite-brain-service/issues/500)) ([2b8a40a](https://github.com/inite-ai/inite-brain-service/commit/2b8a40a3f27fafad49684ccc24d892e35c4bf7f6))
* **ai:** route every transformers load site at the container model cache ([#563](https://github.com/inite-ai/inite-brain-service/issues/563)) ([1d0ce59](https://github.com/inite-ai/inite-brain-service/commit/1d0ce59efa55f4bc0212a17cf36dd0cf9bd0f115))
* **answer-cache:** an answer the belief plane alone supports may be cached ([#660](https://github.com/inite-ai/inite-brain-service/issues/660)) ([ed81374](https://github.com/inite-ai/inite-brain-service/commit/ed81374201240276cda11941b5b01580333c653e))
* **answer-cache:** cache every dependency of an answer, and count usage only for what was served ([#536](https://github.com/inite-ai/inite-brain-service/issues/536)) ([abd5b2b](https://github.com/inite-ai/inite-brain-service/commit/abd5b2b7156a187bc4f2cbc07be3442d694fbdaf))
* **answer-cache:** re-fence every dependency on a cached serve, and stamp it from retrieval ([#564](https://github.com/inite-ai/inite-brain-service/issues/564)) ([83695a2](https://github.com/inite-ai/inite-brain-service/commit/83695a2e362b631fd6de6991fbba1ca1d44277c8))
* **auth,policy:** share the security state that N replicas must agree on ([#552](https://github.com/inite-ai/inite-brain-service/issues/552)) ([89875c9](https://github.com/inite-ai/inite-brain-service/commit/89875c9b49797f03a503363a8820edb9e5dfd101))
* **auth:** background fan-outs walk one roster — registry-active tenants, never the static union ([#548](https://github.com/inite-ai/inite-brain-service/issues/548)) ([00f5bae](https://github.com/inite-ai/inite-brain-service/commit/00f5bae55992fbc0c00bb6f92e7d09122a473c6a))
* **beliefs:** retry the scene consolidation stamp when the store reports a conflict ([#561](https://github.com/inite-ai/inite-brain-service/issues/561)) ([9ad2dc0](https://github.com/inite-ai/inite-brain-service/commit/9ad2dc01d420e6efb0c25d8389115d1fc1897534))
* **beliefs:** two clocks per revision, a full-chain fold on targeted runs, and a compare-and-set revision write ([#537](https://github.com/inite-ai/inite-brain-service/issues/537)) ([877152d](https://github.com/inite-ai/inite-brain-service/commit/877152ddf00d4cb3ed065f16bcef25cefb2a8cac))
* **ci:** key concurrency on the PR, so push and pull_request stop racing ([#529](https://github.com/inite-ai/inite-brain-service/issues/529)) ([0a151de](https://github.com/inite-ai/inite-brain-service/commit/0a151dec2f0efb0154e3117ba80ea0509cefe043))
* **ci:** let an overtaken deploy stand down instead of failing ([#565](https://github.com/inite-ai/inite-brain-service/issues/565)) ([5db0aea](https://github.com/inite-ai/inite-brain-service/commit/5db0aeacfe06e11d68e8cbdd4dbfa3cf9b5af91f))
* **ci:** read the deploy step's context from env so the workflow file is valid again ([#531](https://github.com/inite-ai/inite-brain-service/issues/531)) ([ed78304](https://github.com/inite-ai/inite-brain-service/commit/ed78304396c9fbde1c7e6cede53703893f625176))
* **ci:** the pinned MinIO image vanished from Docker Hub ([#585](https://github.com/inite-ai/inite-brain-service/issues/585)) ([bfc9064](https://github.com/inite-ai/inite-brain-service/commit/bfc9064a9f0780f881d1631d44143b73197ede82))
* **compaction:** a promotion summary keeps the validity of the memory it replaces, and lands with the compaction in one transaction ([#532](https://github.com/inite-ai/inite-brain-service/issues/532)) ([58842da](https://github.com/inite-ai/inite-brain-service/commit/58842dafee823a0f3ff467663e0587000a2c1a3b))
* **compaction:** keep the recompose changefeed cursor bigint so the nightly job stops failing on 3.x ([#530](https://github.com/inite-ai/inite-brain-service/issues/530)) ([f3a9f52](https://github.com/inite-ai/inite-brain-service/commit/f3a9f526a56309b8dc34c61f3299e98941633847))
* **config:** the catalogue told operators the strict-space guard was off ([#583](https://github.com/inite-ai/inite-brain-service/issues/583)) ([a0273ac](https://github.com/inite-ai/inite-brain-service/commit/a0273acf31cddc5860ce580011366b47fbf143cd))
* **conveyor:** the path a deployment ships had no episode, no event time and no persisted trace — found by walking the whole chain with the trace open ([#605](https://github.com/inite-ai/inite-brain-service/issues/605)) ([9061504](https://github.com/inite-ai/inite-brain-service/commit/9061504269f9488c4209632d49aba0b92256a3fb))
* **db:** arbitrate schema migration across replicas and land each file atomically ([#556](https://github.com/inite-ai/inite-brain-service/issues/556)) ([a1f3345](https://github.com/inite-ai/inite-brain-service/commit/a1f334595cf6cd208df0d77a48186ee1f22f42ae))
* **db:** keep schema provisioning off the connection pool and off the lease ([#566](https://github.com/inite-ai/inite-brain-service/issues/566)) ([021c34f](https://github.com/inite-ai/inite-brain-service/commit/021c34facdbb59d2746978e547e86246cc0a50ea))
* **db:** one session discipline for both pools, LIVE channels and the scoped fail-closed path ([#521](https://github.com/inite-ai/inite-brain-service/issues/521)) ([67e883e](https://github.com/inite-ai/inite-brain-service/commit/67e883e69ea94f983ad4ddf9dd8a34645515885b))
* **db:** reconcile FLEXIBLE on every declared field, derived from the migrations rather than retyped ([#526](https://github.com/inite-ai/inite-brain-service/issues/526)) ([2703efb](https://github.com/inite-ai/inite-brain-service/commit/2703efb79902f2dc15de49e40a62019802e0dda0))
* **db:** renew scoped-pool sessions before the driver invalidates them ([#502](https://github.com/inite-ai/inite-brain-service/issues/502)) ([2948e3a](https://github.com/inite-ai/inite-brain-service/commit/2948e3a7743f1df1e522b84126ab0d612192a4fd))
* **deps:** move the multer and js-yaml overrides onto their patched versions ([#514](https://github.com/inite-ai/inite-brain-service/issues/514)) ([fb1eae1](https://github.com/inite-ai/inite-brain-service/commit/fb1eae1d688b11cc55d3e6c40943b3e4ce9af892))
* **documents:** every document writer declares its origin, and the async path keeps the tool-observation hop ([#534](https://github.com/inite-ai/inite-brain-service/issues/534)) ([d2cbd2e](https://github.com/inite-ai/inite-brain-service/commit/d2cbd2e4d62c8b6fbe3a076490e75e4cd49376ab))
* **documents:** SOURCE_META_STRICT polices the caller channel, not brain's own provenance ([#510](https://github.com/inite-ai/inite-brain-service/issues/510)) ([f6053de](https://github.com/inite-ai/inite-brain-service/commit/f6053de0e2f04b2d05b26cca3dc320124ee8079d))
* **embedder:** fail closed on cross-space vector writes, and make the width mismatch unrepresentable ([#503](https://github.com/inite-ai/inite-brain-service/issues/503)) ([0cd331c](https://github.com/inite-ai/inite-brain-service/commit/0cd331ce586ad9d3f9bc43518e2c2000de0562e2))
* **embedder:** retry a failed warmup, and let hybrid search degrade instead of 503 ([#518](https://github.com/inite-ai/inite-brain-service/issues/518)) ([c326532](https://github.com/inite-ai/inite-brain-service/commit/c3265327391dfca27683b29601e53778b901ac27))
* **entities:** identity is tenant-wide, scope is on the fact — legacy per-user copies folded back; timeline carries validFrom; the revision round no longer waits for the auditor's coverage vote ([#650](https://github.com/inite-ai/inite-brain-service/issues/650)) ([677c945](https://github.com/inite-ai/inite-brain-service/commit/677c945ecfba395a415e5b81461c26a60e3e6ae5))
* **evidence:** only an ACTIVE pack install consents to raw-evidence reads ([#528](https://github.com/inite-ai/inite-brain-service/issues/528)) ([a4fbf84](https://github.com/inite-ai/inite-brain-service/commit/a4fbf849a1768526212109ef482d195692ff7025))
* **extraction:** the next turn sees what the last turns of its conversation were filed under ([#631](https://github.com/inite-ai/inite-brain-service/issues/631)) ([a2e78f3](https://github.com/inite-ai/inite-brain-service/commit/a2e78f3d21b55dcd967a6d7379f23162fe7f5ed4))
* **extractor:** local NER merges wordpieces and CJK runs into spans — the pipeline never did ([#616](https://github.com/inite-ai/inite-brain-service/issues/616)) ([1ddfca2](https://github.com/inite-ai/inite-brain-service/commit/1ddfca218aec0ab768927ff9d29ecd21c481c40a))
* **extractor:** production ran the closed CRM vocabulary — the open profile ships; a directly recorded fact is servable; Russian clauses, multilingual instruction triggers, trace eviction ([#627](https://github.com/inite-ai/inite-brain-service/issues/627)) ([f49a1d4](https://github.com/inite-ai/inite-brain-service/commit/f49a1d4a16b0fe07431d401fc5b27b10226dbd5c))
* **feedback,auth:** one rollup delta per standing vote, and suspension that survives activity ([#533](https://github.com/inite-ai/inite-brain-service/issues/533)) ([13623df](https://github.com/inite-ai/inite-brain-service/commit/13623df0b701e8346d40250df3c277892ebe7a62))
* **feedback:** a vote must pass the fact's visibility fence, not just an existence check ([#527](https://github.com/inite-ai/inite-brain-service/issues/527)) ([37d6a24](https://github.com/inite-ai/inite-brain-service/commit/37d6a24f1e3ff53c601eda21c039fbacb1f825cb))
* **fovea:** close the lens-suppression centroid bypass — width and space checked at the write ([#508](https://github.com/inite-ai/inite-brain-service/issues/508)) ([b2fca9b](https://github.com/inite-ai/inite-brain-service/commit/b2fca9ba64a7d3c423cc0aee6b39c09933770569))
* **health:** exempt the probes from rate limiting, so a busy service stays in rotation ([#569](https://github.com/inite-ai/inite-brain-service/issues/569)) ([f36fab4](https://github.com/inite-ai/inite-brain-service/commit/f36fab4e64cef3ca1b3fbe56d6c48383b1b16a50))
* **health:** one readiness vocabulary for /ready, the admin grid and the capability probe ([#539](https://github.com/inite-ai/inite-brain-service/issues/539)) ([b3fe7a5](https://github.com/inite-ai/inite-brain-service/commit/b3fe7a5ac408cd540f1e2a513299d48be8c88309))
* **http:** believe the proxy, so anonymous callers stop sharing one rate-limit bucket ([#575](https://github.com/inite-ai/inite-brain-service/issues/575)) ([dd836c5](https://github.com/inite-ai/inite-brain-service/commit/dd836c59d9d50446cafa83d3779903eea85a8f0b))
* **ingest,search:** an edge is as personal as the facts of its turn — user-scoped turns stamp userId on edges, uniqueness is per scope, every relation read is fenced ([#647](https://github.com/inite-ai/inite-brain-service/issues/647)) ([2a9299a](https://github.com/inite-ai/inite-brain-service/commit/2a9299adac3db15efa043259eb81caf0e8feb6d4))
* **ingest,synthesize:** the user is an entity of their own memory — the userId is the speaker, first-person turns land on the user's own entity, and the answer plane knows who is asking ([#640](https://github.com/inite-ai/inite-brain-service/issues/640)) ([44ae835](https://github.com/inite-ai/inite-brain-service/commit/44ae8351e9b7147ef03de8840725937ef09afffb))
* **ingest:** a first name after the full name resolves to the same person — the judge gets the part as its reason ([#622](https://github.com/inite-ai/inite-brain-service/issues/622)) ([166ce3f](https://github.com/inite-ai/inite-brain-service/commit/166ce3fbea40cc2cd3537d79d693648886cb5109))
* **ingest:** a structured entityRef must not mint a name the graph already knows ([#593](https://github.com/inite-ai/inite-brain-service/issues/593)) ([95ec9a4](https://github.com/inite-ai/inite-brain-service/commit/95ec9a47615dc7ec153cbfdf5f08389bfec313cd))
* **ingest:** an external id is not a name, and an identity that already holds is not an error ([#657](https://github.com/inite-ai/inite-brain-service/issues/657)) ([b91b552](https://github.com/inite-ai/inite-brain-service/commit/b91b5524153ba0c4c4e6ef442c593c720c3e6677))
* **ingest:** inflected mentions file under one entity, and a bare scheduled date is not filed a year back ([#620](https://github.com/inite-ai/inite-brain-service/issues/620)) ([25c3848](https://github.com/inite-ai/inite-brain-service/commit/25c3848220db5bb2bcb9d20a2ca75fb7cf441683))
* **ingest:** link a fact to the turn it came from without an unrelated flag ([#590](https://github.com/inite-ai/inite-brain-service/issues/590)) ([3ed9e52](https://github.com/inite-ai/inite-brain-service/commit/3ed9e528e9ab5fa71bd1105d72cfe5a4ffac7410))
* **jobs:** one identity per process, a fencing epoch on every claim, and a shutdown that drains ([#554](https://github.com/inite-ai/inite-brain-service/issues/554)) ([9d60ed4](https://github.com/inite-ai/inite-brain-service/commit/9d60ed4a0204c0b88e0f2db16054d6579b2e5d4b))
* **jobs:** put every replica-unsafe sweep and boot hook under the lease, and make cursor advances forward-only ([#550](https://github.com/inite-ai/inite-brain-service/issues/550)) ([225472f](https://github.com/inite-ai/inite-brain-service/commit/225472fb24c4bdbde127a296058b6c231a80c8d3))
* **jobs:** repair job_run FLEXIBLE drift and stop the reaper hiding its own failure ([#513](https://github.com/inite-ai/inite-brain-service/issues/513)) ([be86472](https://github.com/inite-ai/inite-brain-service/commit/be8647212516e870b45e8980c4e966734d596195))
* **landing:** one refresh per refresh token — concurrent renewals share the rotation, and /api/auth/me stores what it renewed ([#641](https://github.com/inite-ai/inite-brain-service/issues/641)) ([e57752a](https://github.com/inite-ai/inite-brain-service/commit/e57752a047902fcb9fd9331a5701c5a94682b836))
* **landing:** the quickstart was still teaching the old connect flow ([#580](https://github.com/inite-ai/inite-brain-service/issues/580)) ([6b8f107](https://github.com/inite-ai/inite-brain-service/commit/6b8f107eed9ed73039cf89b48c3e442d7a39f82a))
* **landing:** the session renews itself — the refresh token the callback stored is finally used ([#633](https://github.com/inite-ai/inite-brain-service/issues/633)) ([23fc513](https://github.com/inite-ai/inite-brain-service/commit/23fc51374ea48945da2fa64f6b12949a5feffafb))
* **live,vectors:** repair the LIVE channel after an outage, and stop the width repair re-embedding whole tenants ([#558](https://github.com/inite-ai/inite-brain-service/issues/558)) ([e82ea54](https://github.com/inite-ai/inite-brain-service/commit/e82ea54aa38afe67c69e136934a64be0062f74f2))
* **monitoring:** make alert rules actually load, and make "never worked" visible ([#515](https://github.com/inite-ai/inite-brain-service/issues/515)) ([0683fb5](https://github.com/inite-ai/inite-brain-service/commit/0683fb58260d4fc8b0de22ce9c34d10184332a17))
* **onboarding:** make the connect path tell the truth (wave 0) ([#560](https://github.com/inite-ai/inite-brain-service/issues/560)) ([6ba82e9](https://github.com/inite-ai/inite-brain-service/commit/6ba82e92a9604a5374ee1d41cf313107be219901))
* **ops:** edge liveness on /health, a runbook that matches the code, and the probe on by default ([#522](https://github.com/inite-ai/inite-brain-service/issues/522)) ([6fe2f87](https://github.com/inite-ai/inite-brain-service/commit/6fe2f87ce7b90f502520bd33b33ea87793da067c))
* **reads:** open the per-user read fence by default ([#594](https://github.com/inite-ai/inite-brain-service/issues/594)) ([ac1a6a9](https://github.com/inite-ai/inite-brain-service/commit/ac1a6a9e56a2cdf159f87e3e96e1fc81ae8656d6))
* **registry:** one attribute, one predicate — consolidate the coined vocabulary and close the belief slots it merges ([#602](https://github.com/inite-ai/inite-brain-service/issues/602)) ([90d0240](https://github.com/inite-ai/inite-brain-service/commit/90d024099d35920a38fbc13af29b786c43c1e8e0))
* **replicas:** make the calibration map, admin artifacts and admin streams replica-coherent ([#553](https://github.com/inite-ai/inite-brain-service/issues/553)) ([f3efe16](https://github.com/inite-ai/inite-brain-service/commit/f3efe1603bc054072e08b3ede30f47879ad60216))
* **review:** seven integrity defects — belief CAS watermark, conditional promotion, active-pack consent, answer_cache erasure, dedupe hop ([#557](https://github.com/inite-ai/inite-brain-service/issues/557)) ([c832798](https://github.com/inite-ai/inite-brain-service/commit/c8327985ca72e22c97ec5f5253157b16b2883e1c))
* **router:** move the NLI intent model to a public repo, back off failed warmups, and show them as degraded ([#546](https://github.com/inite-ai/inite-brain-service/issues/546)) ([c6bd4f4](https://github.com/inite-ai/inite-brain-service/commit/c6bd4f4db0be8953722054e444659eea475dff60))
* **runtime:** close session recovery and embedding readiness gaps ([#504](https://github.com/inite-ai/inite-brain-service/issues/504)) ([b2663a9](https://github.com/inite-ai/inite-brain-service/commit/b2663a9fe70b571eb1250742df3f9abd0a0c2cf1))
* **scenes:** make the backlink re-run reconcile pointers instead of unioning them ([#547](https://github.com/inite-ai/inite-brain-service/issues/547)) ([e0c5854](https://github.com/inite-ai/inite-brain-service/commit/e0c585410bf1f1e4f5c25adfb05bd277e9a607b2))
* **search:** detect a missing HNSW index instead of waiting for an error that never comes ([#506](https://github.com/inite-ai/inite-brain-service/issues/506)) ([02204a0](https://github.com/inite-ai/inite-brain-service/commit/02204a0d49f6230708dd4ba1784a98ed7537dbab))
* **search:** remember a tenant's missing HNSW index instead of rediscovering it on every query ([#525](https://github.com/inite-ai/inite-brain-service/issues/525)) ([9052981](https://github.com/inite-ai/inite-brain-service/commit/9052981af48af5f3f437fc69b0ead378a36779f4))
* **serving,extraction:** the history suffix and grounding quotes reach the generator again; the extractor decides a coined predicate's cardinality; relations enter the memory and close through supersedes; a relation answer is cached ([#632](https://github.com/inite-ai/inite-brain-service/issues/632)) ([4788a7b](https://github.com/inite-ai/inite-brain-service/commit/4788a7be0e5ae7a731f29f40c4be5db17d775226))
* **synthesize:** give the L3 degrade path window centers from every anchor source ([#545](https://github.com/inite-ai/inite-brain-service/issues/545)) ([cb155c5](https://github.com/inite-ai/inite-brain-service/commit/cb155c5f7ce566625897dc3f6c52d657b9f2fcdc))
* **synthesize:** relation lines carry no bracket, and the plausibility veto comes off the shipped assembly ([#615](https://github.com/inite-ai/inite-brain-service/issues/615)) ([7f83160](https://github.com/inite-ai/inite-brain-service/commit/7f83160b163c4b66ab882ca5d049a0d31e1bacba))
* **synthesize:** the generator cites short handles, and the id comes back in code ([#613](https://github.com/inite-ai/inite-brain-service/issues/613)) ([19714cc](https://github.com/inite-ai/inite-brain-service/commit/19714cc8f574fe67b05eeb864bc2e057fd870f8e))
* **synthesize:** the verifier accepts arithmetic on the evidence — a percentage of a stated amount is not a new claim ([#629](https://github.com/inite-ai/inite-brain-service/issues/629)) ([bb38d0a](https://github.com/inite-ai/inite-brain-service/commit/bb38d0a4ddea28fb5d492546d2da461f43352490))
* **synthesize:** the verifier knows the evidence is the current state — "currently" on a shown fact is not a claim ([#637](https://github.com/inite-ai/inite-brain-service/issues/637)) ([ceb6141](https://github.com/inite-ai/inite-brain-service/commit/ceb6141b6c35590cc72438433d99a7535d598753))
* **synthesize:** the verifier reads a transition fact as the state it produced — "moved_to: Braga" supports "lives in Braga" ([#649](https://github.com/inite-ai/inite-brain-service/issues/649)) ([65742fe](https://github.com/inite-ai/inite-brain-service/commit/65742fe1990072273c9875afe74b7df4b2bec0f0))
* **synthesize:** time arbitrates between the belief plane and the fact plane — a fact dated after a belief's revision outdates the belief, which leaves the prompt instead of demoting the newer fact ([#646](https://github.com/inite-ai/inite-brain-service/issues/646)) ([6983e85](https://github.com/inite-ai/inite-brain-service/commit/6983e85f1ce885f758d7eff98dd2b50c0fef9946))
* **telemetry:** record the decisions a default deployment actually makes ([#591](https://github.com/inite-ai/inite-brain-service/issues/591)) ([383c66a](https://github.com/inite-ai/inite-brain-service/commit/383c66a26635988c575f2da01624633ec8e80242))
* **vectors:** build only the HNSW indexes a query consumes, and let the segment leg ride its index ([#542](https://github.com/inite-ai/inite-brain-service/issues/542)) ([8a2d036](https://github.com/inite-ai/inite-brain-service/commit/8a2d036d23c2ccc3ed5cf4794d70feb0754b8311))
* **vectors:** retry a boot-deferred corpus repair as soon as the embedder is warm ([#543](https://github.com/inite-ai/inite-brain-service/issues/543)) ([2d393d2](https://github.com/inite-ai/inite-brain-service/commit/2d393d21757dacb7ddef807e23f32270714489e0))
* **vectors:** width-gate every cosine scan, census the corpus, and repair it on boot and nightly ([#540](https://github.com/inite-ai/inite-brain-service/issues/540)) ([36af90e](https://github.com/inite-ai/inite-brain-service/commit/36af90e230862626d9db65d3cf7058a1b1321b01))


### Performance Improvements

* **ci:** stop ts-jest typechecking what tsc already typechecked, and keep its cache ([#519](https://github.com/inite-ai/inite-brain-service/issues/519)) ([59308e1](https://github.com/inite-ai/inite-brain-service/commit/59308e1406861fcde3be631940d32b00122c1310))
* **search:** the entity cross-encoder pass runs only when its order decides something ([#635](https://github.com/inite-ai/inite-brain-service/issues/635)) ([be3324a](https://github.com/inite-ai/inite-brain-service/commit/be3324a87a936a96b66d8fd18d428d0475f62ec8))
* **serving:** the answer path stops paying for work it throws away — cross-encoder inside its budget, probes and passes side by side, the embedder off the event loop ([#625](https://github.com/inite-ai/inite-brain-service/issues/625)) ([6bf5fe2](https://github.com/inite-ai/inite-brain-service/commit/6bf5fe213ce713f09566082aeea65ee82826c6aa))

## [2.2.0](https://github.com/inite-ai/inite-brain-service/compare/v2.1.0...v2.2.0) (2026-09-07)


### Features

* **beliefs:** belief-aware serving lane with belief citations ([#412](https://github.com/inite-ai/inite-brain-service/issues/412)) ([5b754c6](https://github.com/inite-ai/inite-brain-service/commit/5b754c65b8de8bdf1116ac9ba18ddeae2e25eece))
* **beliefs:** read API behind BELIEFS_API_ENABLED ([#406](https://github.com/inite-ai/inite-brain-service/issues/406)) ([dc99017](https://github.com/inite-ai/inite-brain-service/commit/dc99017d46653b6594049fde9a6a22cc40e827a9))
* **beliefs:** semantic belief substrate + scene promotion ([#405](https://github.com/inite-ai/inite-brain-service/issues/405)) ([d76a9d6](https://github.com/inite-ai/inite-brain-service/commit/d76a9d6b1fa827b70b8eeba7805ae21b30668012))
* **beliefs:** wire BELIEFS_FACT_DAMPING — demote fact lines contradicted by current beliefs ([#440](https://github.com/inite-ai/inite-brain-service/issues/440)) ([ec5cb00](https://github.com/inite-ai/inite-brain-service/commit/ec5cb002f834988597510ae812b43cf805ed745b))
* **compaction:** per-tenant retention overrides + promotion corroboration floor + conflict guard ([#377](https://github.com/inite-ai/inite-brain-service/issues/377)) ([e62751a](https://github.com/inite-ai/inite-brain-service/commit/e62751a8f100aa6ece57fafde6d8935ffbf36b65))
* **consent:** media/biometric consent tier — read_media scope, pack modality consent, fail-closed media PII gate ([#380](https://github.com/inite-ai/inite-brain-service/issues/380)) ([09972b0](https://github.com/inite-ai/inite-brain-service/commit/09972b0c3a470abdfdf26e3ee42f4da47534357d))
* **deploy:** enable answer conditioning in prod — broad-question coverage ([#439](https://github.com/inite-ai/inite-brain-service/issues/439)) ([9dc0e02](https://github.com/inite-ai/inite-brain-service/commit/9dc0e0294ca0ba1825d2c6a871b6f81bdfce6cbb))
* **deploy:** enable literal-harvest and belief-transition flags in prod ([#427](https://github.com/inite-ai/inite-brain-service/issues/427)) ([376d50a](https://github.com/inite-ai/inite-brain-service/commit/376d50a2d87195e4ec037662ec1dec4648f59461))
* **deploy:** enable memory-fitness fix-wave flags in prod ([#420](https://github.com/inite-ai/inite-brain-service/issues/420)) ([3420d00](https://github.com/inite-ai/inite-brain-service/commit/3420d00291daf2f44a50ef1da2f313a8613f17f7))
* **deploy:** enable mention-path conflict formation + transition classifier in prod ([#447](https://github.com/inite-ai/inite-brain-service/issues/447)) ([e93e7ac](https://github.com/inite-ai/inite-brain-service/commit/e93e7ac5f2df7c29cba2a8f2d6b0ebc709057562))
* **deploy:** enable state-verb harvest in prod; clarify scene-traces catalog default ([#436](https://github.com/inite-ai/inite-brain-service/issues/436)) ([b196826](https://github.com/inite-ai/inite-brain-service/commit/b1968260add064c57455071d230fc01f45a75b12))
* **deploy:** enable the s07/k07 root-cause wave in prod ([#458](https://github.com/inite-ai/inite-brain-service/issues/458)) ([032ecdc](https://github.com/inite-ai/inite-brain-service/commit/032ecdc36f952262453d2727e0c2cd04a92abf6a))
* **deploy:** enable the temporal tiebreaker in prod ([#466](https://github.com/inite-ai/inite-brain-service/issues/466)) ([0f59f31](https://github.com/inite-ai/inite-brain-service/commit/0f59f31d1cb3c21184d9f22352b21a2d6dc1ca40))
* **deploy:** full production enablement wave — every default-off feature ON ([#414](https://github.com/inite-ai/inite-brain-service/issues/414)) ([7d79f3c](https://github.com/inite-ai/inite-brain-service/commit/7d79f3cda31d6f01df62c396f3ce3a8da423cc4f))
* **eval:** code-memory battery — coding-agent corpus with pack vocab, transitions and serving checks ([#441](https://github.com/inite-ai/inite-brain-service/issues/441)) ([5476f77](https://github.com/inite-ai/inite-brain-service/commit/5476f775cf3eccb5b5eb801a9578d227c0d06f89))
* **eval:** domain-pack battery — install→vocab→trace chain with multi-domain tracing ([#434](https://github.com/inite-ai/inite-brain-service/issues/434)) ([c26b89c](https://github.com/inite-ai/inite-brain-service/commit/c26b89cb0232a5d912a1c158714d7c39185c9388))
* **eval:** first-person memory fitness harness ([#411](https://github.com/inite-ai/inite-brain-service/issues/411)) ([eb6dfe5](https://github.com/inite-ai/inite-brain-service/commit/eb6dfe5a35d65c56f886670926bc149bbaa05a83))
* **eval:** state-transition eval battery — mechanical mutable-world-state checks ([#425](https://github.com/inite-ai/inite-brain-service/issues/425)) ([2d23275](https://github.com/inite-ai/inite-brain-service/commit/2d23275e5a889ab22a936024877e8f69f665b5be))
* **eval:** variation axis for the state-transitions battery — paraphrase and RU corpora ([#463](https://github.com/inite-ai/inite-brain-service/issues/463)) ([98416e0](https://github.com/inite-ai/inite-brain-service/commit/98416e077bcadded62423eaa511aade49469dedd))
* **evidence:** fragment retrieval lane + fragment citations ([#404](https://github.com/inite-ai/inite-brain-service/issues/404)) ([8bf86fd](https://github.com/inite-ai/inite-brain-service/commit/8bf86fd32f3e1022eddbe40a78a8148d7bad4bca))
* **evidence:** grounding status on claims — fail-closed capture, promotion + serving gates ([#388](https://github.com/inite-ai/inite-brain-service/issues/388)) ([c8d4e94](https://github.com/inite-ai/inite-brain-service/commit/c8d4e94dc23d81b94ca19b347d11d752dd000154))
* **evidence:** metadata-only evidence asset ingest ([#400](https://github.com/inite-ai/inite-brain-service/issues/400)) ([b6bea93](https://github.com/inite-ai/inite-brain-service/commit/b6bea9333bd2d7840cda4a0da0bee2c5dc028488))
* **evidence:** multimodal evidence substrate — assets, fragments, derived representations (0109) ([#382](https://github.com/inite-ai/inite-brain-service/issues/382)) ([7d346ac](https://github.com/inite-ai/inite-brain-service/commit/7d346ac43d171e887f80a8fda9b5919bee16f5a6))
* **evidence:** port multimodal contract + lifecycle hardening (evidence blob GC, strict pack validation) ([#392](https://github.com/inite-ai/inite-brain-service/issues/392)) ([dafa9da](https://github.com/inite-ai/inite-brain-service/commit/dafa9da09412323ddc3f5e53776ca85ae973e46c))
* **evidence:** processing lifecycle — broker, idempotent runs, quarantine seams ([#402](https://github.com/inite-ai/inite-brain-service/issues/402)) ([8758e12](https://github.com/inite-ai/inite-brain-service/commit/8758e12cf70a0337e4159a7569d3277b077e2507))
* **evidence:** single raw-read gateway — gate ladder, signed URLs, access audit ([#408](https://github.com/inite-ai/inite-brain-service/issues/408)) ([def7ee8](https://github.com/inite-ai/inite-brain-service/commit/def7ee8ee5fea53888baf817271f1cd0b291e0d2))
* **evidence:** split immutable assets from ownership grants (0122) ([#401](https://github.com/inite-ai/inite-brain-service/issues/401)) ([4a412c2](https://github.com/inite-ai/inite-brain-service/commit/4a412c2e3bcba2ebe91db981bb5593932e9ceac2))
* **extraction:** deterministic literal-harvest lane (EXTRACTOR_LITERAL_HARVEST, default off) ([#423](https://github.com/inite-ai/inite-brain-service/issues/423)) ([ed676dc](https://github.com/inite-ai/inite-brain-service/commit/ed676dc979e9a27998a6d686a657f59105131dea))
* **extraction:** deterministic state-verb harvest lane (EXTRACTOR_STATE_VERB_HARVEST) ([#429](https://github.com/inite-ai/inite-brain-service/issues/429)) ([108e6f3](https://github.com/inite-ai/inite-brain-service/commit/108e6f32062a605575ce4992d785e0547a673879))
* **extraction:** language-agnostic transition classifier (module only, not wired) ([#430](https://github.com/inite-ai/inite-brain-service/issues/430)) ([416a1cc](https://github.com/inite-ai/inite-brain-service/commit/416a1ccbf3585b3f43714dfa10377f06dc96454d))
* **extractor:** coding-domain verbs in the state-verb harvest lexicon ([#437](https://github.com/inite-ai/inite-brain-service/issues/437)) ([05da2dc](https://github.com/inite-ai/inite-brain-service/commit/05da2dc62a3506ae389e6c3b4db7f0a0073e325a))
* **extractor:** wire the transition classifier behind EXTRACTOR_TRANSITION_CLASSIFIER ([#446](https://github.com/inite-ai/inite-brain-service/issues/446)) ([f12ffde](https://github.com/inite-ai/inite-brain-service/commit/f12ffde42ff414a5d4507caf68f4a162835f19ae))
* **facts:** deterministic status landing for calendar-anchored artifact lifecycle claims ([#464](https://github.com/inite-ai/inite-brain-service/issues/464)) ([995468c](https://github.com/inite-ai/inite-brain-service/commit/995468c56bb807f00ad97d4c2e763b77a6e08d44))
* **facts:** mention-path conflict formation — competing pairs for extracted contradictions ([#444](https://github.com/inite-ai/inite-brain-service/issues/444)) ([3e8622d](https://github.com/inite-ai/inite-brain-service/commit/3e8622daa249d7b640934a2013139954af66ff3f))
* **facts:** slot canonicalization — cross-predicate contradictions meet in one slot ([#450](https://github.com/inite-ai/inite-brain-service/issues/450)) ([036ddfc](https://github.com/inite-ai/inite-brain-service/commit/036ddfce1e7b6cd68ecef31cc9708857faaf2261))
* **fovea:** confidence-gated L3 escalation depth (adaptive, static fallback, default-off) ([#331](https://github.com/inite-ai/inite-brain-service/issues/331)) ([3d2384f](https://github.com/inite-ai/inite-brain-service/commit/3d2384fbc9bc5bbd54037843710d193754ce4191))
* **fovea:** evidence-capability verdict gate + outcome telemetry modality dimensions (0113) ([#383](https://github.com/inite-ai/inite-brain-service/issues/383)) ([dd7f243](https://github.com/inite-ai/inite-brain-service/commit/dd7f2432461960449a4dcce4a2c390030f53db5e))
* **fovea:** focus-signal capture + per-class calibration foundation (serving-neutral, default-off) ([#329](https://github.com/inite-ai/inite-brain-service/issues/329)) ([558a155](https://github.com/inite-ai/inite-brain-service/commit/558a155ab5673b42184e215bd84b1c57cad7a1ed))
* **fovea:** L3 anchor independence — direct/segment/temporal aux anchor sources when fact anchors are empty ([#373](https://github.com/inite-ai/inite-brain-service/issues/373)) ([8a3771d](https://github.com/inite-ai/inite-brain-service/commit/8a3771d013d81b774f91de5d715467c11943bdc0))
* **fovea:** L3 evidence citations — episode-level references for transcript-grounded claims ([#376](https://github.com/inite-ai/inite-brain-service/issues/376)) ([115422e](https://github.com/inite-ai/inite-brain-service/commit/115422ea3caafdbccbe8f5737e27321cbc31b7bd))
* **fovea:** lens-suppression governor — subtractive per-class lane suppression (adaptive, static fallback, default-off) ([#334](https://github.com/inite-ai/inite-brain-service/issues/334)) ([#334](https://github.com/inite-ai/inite-brain-service/issues/334)) ([5ef09de](https://github.com/inite-ai/inite-brain-service/commit/5ef09de2c0561c158c8729beb25cd4e049a3986b))
* **fovea:** pack attention hints as ordering-only anchor boost ([#399](https://github.com/inite-ai/inite-brain-service/issues/399)) ([88d05b5](https://github.com/inite-ai/inite-brain-service/commit/88d05b5381acca8941a70ec3ac1c156b436f87b0))
* **fovea:** per-class calibrated abstention threshold (adaptive, static fallback, default-off) ([#332](https://github.com/inite-ai/inite-brain-service/issues/332)) ([49c50d9](https://github.com/inite-ai/inite-brain-service/commit/49c50d9616e955486ba14a1c71f830b440124906))
* **fovea:** verifier answer-integrity arm — post-grounding plausibility gate + require-citations guard (both default-off) ([#337](https://github.com/inite-ai/inite-brain-service/issues/337)) ([a03f309](https://github.com/inite-ai/inite-brain-service/commit/a03f3095d9357ae07fe92fcfe0c00e2697f0b5ac))
* **fovea:** verifier-controlled fragment zoom — one bounded re-verify step ([#410](https://github.com/inite-ai/inite-brain-service/issues/410)) ([965b009](https://github.com/inite-ai/inite-brain-service/commit/965b009238c6bdbae0f2a6a63e80a4d7032dc17e))
* **ingest:** alias-aware entity resolution for code identifiers ([#453](https://github.com/inite-ai/inite-brain-service/issues/453)) ([1bd8b2e](https://github.com/inite-ai/inite-brain-service/commit/1bd8b2e570f410e53274fef1c89672e3dc74c8dc))
* **ingest:** article-insensitive entity reuse — one referent, one entity ([#454](https://github.com/inite-ai/inite-brain-service/issues/454)) ([bd8ee7d](https://github.com/inite-ai/inite-brain-service/commit/bd8ee7db39aa8114fafbb8bd9eb60a642e32164b))
* **ingest:** confidence-gate the write-side language stamp ([#460](https://github.com/inite-ai/inite-brain-service/issues/460)) ([abda38e](https://github.com/inite-ai/inite-brain-service/commit/abda38e856e392933fc153ff547efcf474a810d6))
* **ingest:** humanized predicate names in fact index text ([#451](https://github.com/inite-ai/inite-brain-service/issues/451)) ([1acce24](https://github.com/inite-ai/inite-brain-service/commit/1acce24a970a7cd7a1ea8b5cedbd5c39085e45c4))
* **mcp:** fact read tools, tool-observation ref on ingest_document, full-capability connector shim ([#393](https://github.com/inite-ai/inite-brain-service/issues/393)) ([5d8a0ad](https://github.com/inite-ai/inite-brain-service/commit/5d8a0aded84d7c2363a7fd49c07cf382cb78bc8a))
* **mcp:** tool observations — content-free evidence anchors for tool results (0111) ([#385](https://github.com/inite-ai/inite-brain-service/issues/385)) ([c9c4f39](https://github.com/inite-ai/inite-brain-service/commit/c9c4f3961ed4c697d5940ca641ae7267fbc38b5c))
* **mri:** measurement layer — MRI report + economics Pareto reporter (read-only, honest pending-eval) ([#338](https://github.com/inite-ai/inite-brain-service/issues/338)) ([831e6c1](https://github.com/inite-ai/inite-brain-service/commit/831e6c1d4520bcc4cdc9aa37e613dbaf368b541a))
* **multilingual:** confidence-aware language attribution + soft same-language boost (Tier 1, default-off) ([#351](https://github.com/inite-ai/inite-brain-service/issues/351)) ([f25f8d3](https://github.com/inite-ai/inite-brain-service/commit/f25f8d34f120ad489b594428b40413423c148003))
* **multilingual:** embeddingSpaceId + zero-downtime space migration protocol (Tier 2, default-off) ([#352](https://github.com/inite-ai/inite-brain-service/issues/352)) ([da3533a](https://github.com/inite-ai/inite-brain-service/commit/da3533a1460c2da8ba77646773a848a623eead6e))
* **multilingual:** hierarchical per-language calibration + answer-language guard (Tier 5, default-off) ([#356](https://github.com/inite-ai/inite-brain-service/issues/356)) ([89e52bb](https://github.com/inite-ai/inite-brain-service/commit/89e52bb227b6373368417f5844454c682afad016))
* **multilingual:** language-agnostic lane classifier + locale-time decomposition + typed conflict detection (Tier 4, default-off) ([#355](https://github.com/inite-ai/inite-brain-service/issues/355)) ([c192467](https://github.com/inite-ai/inite-brain-service/commit/c19246763503d47937c873ab5e45bdbea1b9d246))
* **multilingual:** reversible entity resolution + identifier policy + CJK segmentation (Tier 3, default-off) ([#353](https://github.com/inite-ai/inite-brain-service/issues/353)) ([2f397cb](https://github.com/inite-ai/inite-brain-service/commit/2f397cbe09172983b4e0aba31393e508da029a83))
* **outcomes:** transactional idempotent writes + decision-context telemetry (0119) ([#391](https://github.com/inite-ai/inite-brain-service/issues/391)) ([f1709d3](https://github.com/inite-ai/inite-brain-service/commit/f1709d346a804bed854225bed7c1d205a46cceb8))
* **packs:** builtin memoryModel visibility — reader unions BUILTIN_PACKS declarations ([#442](https://github.com/inite-ai/inite-brain-service/issues/442)) ([59ee1ee](https://github.com/inite-ai/inite-brain-service/commit/59ee1ee2631fc88249d6c0cc31ccbb309debf02a))
* **packs:** code_memory 0.4.0 — extractionProfile, ontology, memoryModel, eval fixtures ([#443](https://github.com/inite-ai/inite-brain-service/issues/443)) ([d9f9cdb](https://github.com/inite-ai/inite-brain-service/commit/d9f9cdbc50fd2fb3ea96c209083ea1fc214eb543))
* **packs:** industry packs 0.2.0 — memoryModel, eval fixtures for all six domains ([#452](https://github.com/inite-ai/inite-brain-service/issues/452)) ([b0d1ec9](https://github.com/inite-ai/inite-brain-service/commit/b0d1ec9c8d55dd3125c1bdc023de5525c35d6d71))
* **packs:** memoryModel manifest section — domain perception contract ([#381](https://github.com/inite-ai/inite-brain-service/issues/381)) ([b29eaec](https://github.com/inite-ai/inite-brain-service/commit/b29eaec066a6b007a6d3fad83f43aeeb87f95a2a))
* **packs:** scene and state-delta candidate projections (default-deny redaction) ([#403](https://github.com/inite-ai/inite-brain-service/issues/403)) ([983e40c](https://github.com/inite-ai/inite-brain-service/commit/983e40c212b0a043f1348bda928207691c069f5c))
* **provenance:** PROVENANCE_EPISODE_NEIGHBOURS — sibling-turn widening of the one-hop provenance read (default off) ([#416](https://github.com/inite-ai/inite-brain-service/issues/416)) ([acf0a1e](https://github.com/inite-ai/inite-brain-service/commit/acf0a1e4a93987edf623e4d03680a7b38152e657))
* **provenance:** summary episode stamping + bounded recursive support-closure (Evidence plane) ([#371](https://github.com/inite-ai/inite-brain-service/issues/371)) ([1f60207](https://github.com/inite-ai/inite-brain-service/commit/1f602073e9de86325453423daab55293b59f4a3a))
* **provenance:** typed support graph — memory_support edges + closure walk ([#389](https://github.com/inite-ai/inite-brain-service/issues/389)) ([af28fd9](https://github.com/inite-ai/inite-brain-service/commit/af28fd96a8e8341750eaf1d50fa61cc811854a8b))
* **scenes:** evidence links — reconstructed_from edges to fragments and assets ([#407](https://github.com/inite-ai/inite-brain-service/issues/407)) ([2a87276](https://github.com/inite-ai/inite-brain-service/commit/2a8727602bd837c2d8031e62a959c288f45bc6c5))
* **scenes:** fingerprinted reconstruction versions + immutable enrichment ([#386](https://github.com/inite-ai/inite-brain-service/issues/386)) ([138c391](https://github.com/inite-ai/inite-brain-service/commit/138c3914c800b8d9eca3c07141fe6687eb684755))
* **scenes:** LLM enrichment + fact backlink + version purge (Brain v2 PR2) ([#374](https://github.com/inite-ai/inite-brain-service/issues/374)) ([4e7ca32](https://github.com/inite-ai/inite-brain-service/commit/4e7ca32aeddeedaeb0e2308de554720b62184f8a))
* **scenes:** memory_episode shadow substrate — versioned scene segmentation over raw episodes (0106) ([#370](https://github.com/inite-ai/inite-brain-service/issues/370)) ([25806dd](https://github.com/inite-ai/inite-brain-service/commit/25806ddb81aa6b552f8e586f20d36c46fe2b2caf))
* **search:** verified-use ranking/decay signals + tenant-aware decay resolution ([#378](https://github.com/inite-ai/inite-brain-service/issues/378)) ([92f123f](https://github.com/inite-ai/inite-brain-service/commit/92f123f73abb7ed03a3e843f92522c052c4d37ea))
* **strategy:** tool-trajectory experience memory (bet [#3](https://github.com/inite-ai/inite-brain-service/issues/3), default-off) ([#340](https://github.com/inite-ai/inite-brain-service/issues/340)) ([f0476c8](https://github.com/inite-ai/inite-brain-service/commit/f0476c841d24abf187a6a21551625326defc264a))
* **telemetry:** append-only memory outcome events + write-path rollup (0107) ([#372](https://github.com/inite-ai/inite-brain-service/issues/372)) ([2261fcb](https://github.com/inite-ai/inite-brain-service/commit/2261fcb44a88b0422305dad50e79012a622f5b38))
* **tenancy:** production tenant_registry backing knownCompanyIds (fan-out + platform-scope no longer empty in prod-JWKS) (R4) ([#367](https://github.com/inite-ai/inite-brain-service/issues/367)) ([2acec05](https://github.com/inite-ai/inite-brain-service/commit/2acec05ca16a82c303096fcd3181f0764e776e8d))


### Bug Fixes

* **answer-cache:** additive-write freshness probe + hardening (scope-before-cap, new-entity TTL, language-agnostic enum) — audit F1 + R2 ([#339](https://github.com/inite-ai/inite-brain-service/issues/339)) ([15c21a1](https://github.com/inite-ai/inite-brain-service/commit/15c21a1e2c9c5f001b7a403ad5bc5591a2b1d00e))
* **audit:** atomic changefeed drain + deterministic event id + changefeedRow() in all consumers (R4) ([#366](https://github.com/inite-ai/inite-brain-service/issues/366)) ([55b9be0](https://github.com/inite-ai/inite-brain-service/commit/55b9be0325b302872d0ba201c02982dca695523c))
* **auth:** deny cross-tenant admin ops without platform scope + gate (P0) ([#348](https://github.com/inite-ai/inite-brain-service/issues/348)) ([527720c](https://github.com/inite-ai/inite-brain-service/commit/527720c972312264dcb3aa2a5c9cd85f45b8a135))
* **beliefs:** belief promotion misses state transitions — negation deltas + field fold ([#135](https://github.com/inite-ai/inite-brain-service/issues/135)) ([#426](https://github.com/inite-ai/inite-brain-service/issues/426)) ([49f205e](https://github.com/inite-ai/inite-brain-service/commit/49f205eb36bf61ca23a334dbffa425ab58f7c7dc))
* **beliefs:** belief-lane prompt variant must preserve abstention discipline ([#413](https://github.com/inite-ai/inite-brain-service/issues/413)) ([ae30a30](https://github.com/inite-ai/inite-brain-service/commit/ae30a30f2ba7ba529c248daa8136e233961fdfe1))
* **beliefs:** disambiguate the belief-lane date token from event-date stamps (BELIEFS_LANE_DATE_DISAMBIGUATION) ([#415](https://github.com/inite-ai/inite-brain-service/issues/415)) ([732efbc](https://github.com/inite-ai/inite-brain-service/commit/732efbcd492bc07177a4398f3e0edab9fbb39f8a))
* **beliefs:** supersede foldable-field orphan beliefs on promotion ([#438](https://github.com/inite-ai/inite-brain-service/issues/438)) ([c6bbdc4](https://github.com/inite-ai/inite-brain-service/commit/c6bbdc4704b963b9585d70819b833e21dca5523f))
* **brain-landing:** fail-closed end-user BFF exchange + pin userId to session ([#342](https://github.com/inite-ai/inite-brain-service/issues/342)) ([3cec8d9](https://github.com/inite-ai/inite-brain-service/commit/3cec8d910725dfe7db3986e0752902d42b8acbac))
* **ci:** keep ONNX models out of the in-process e2e worker ([#379](https://github.com/inite-ai/inite-brain-service/issues/379)) ([7882547](https://github.com/inite-ai/inite-brain-service/commit/788254756a33ec10063f0f76531c806df4337efa))
* **ci:** unblock build-test — 30-min timeout + modality-only memoryModel acceptance ([#390](https://github.com/inite-ai/inite-brain-service/issues/390)) ([8fdf449](https://github.com/inite-ai/inite-brain-service/commit/8fdf449fc72f4d2a83d11ea470077eb230d1611a))
* **db:** 0093 scope backfill dies on 3.2.4 planner leaking NONE rows through indexed WHERE ([#422](https://github.com/inite-ai/inite-brain-service/issues/422)) ([1ca859a](https://github.com/inite-ai/inite-brain-service/commit/1ca859a1b74147d1ce7b5038f40ba124c64c130a))
* **db:** harden DELETE-WHERE statements against the SurrealDB 3.2.4 compound-index planner no-op ([#375](https://github.com/inite-ai/inite-brain-service/issues/375)) ([57f4c86](https://github.com/inite-ai/inite-brain-service/commit/57f4c867ea83e705a79cd21373d3b46ead696cd3))
* **db:** re-attach audit CHANGEFEED for 3.x-first tenants via DEFINE TABLE OVERWRITE (0105) ([#368](https://github.com/inite-ai/inite-brain-service/issues/368)) ([3268785](https://github.com/inite-ai/inite-brain-service/commit/32687859521ef47491eb96f6bfc75e4b74d84abb))
* **deploy:** AUTH_SERVICE_ISSUER must match the auth-service's real iss (auth-api host) ([#421](https://github.com/inite-ai/inite-brain-service/issues/421)) ([d37a762](https://github.com/inite-ai/inite-brain-service/commit/d37a7625348aafc0d34a46d2bb4ee6477450b19b))
* **deploy:** move enablement flags to env_file — run script blew the 21k expression limit ([#418](https://github.com/inite-ai/inite-brain-service/issues/418)) ([ccbc573](https://github.com/inite-ai/inite-brain-service/commit/ccbc573f2981ce8967c10f9fe7d585299e8a7075))
* **deploy:** route /registry to the backend — public pack catalog was a prod 404 ([#433](https://github.com/inite-ai/inite-brain-service/issues/433)) ([c61d427](https://github.com/inite-ai/inite-brain-service/commit/c61d427b9d2691adc16a90df6e131a26b4c6f9be))
* **eval:** k10 measures identity — predicate-agnostic markers + invariant slotting fewshot ([#459](https://github.com/inite-ai/inite-brain-service/issues/459)) ([40b45f7](https://github.com/inite-ai/inite-brain-service/commit/40b45f787a7d025941575d173425558996cdc79f))
* **eval:** memory-fitness runner must pass userId to timeline/competing reads ([#419](https://github.com/inite-ai/inite-brain-service/issues/419)) ([72dc4d4](https://github.com/inite-ai/inite-brain-service/commit/72dc4d4c8f9ad0bb176e4795c193597a056d2650))
* **eval:** s05 accepts third-person ownership phrasing ([#432](https://github.com/inite-ai/inite-brain-service/issues/432)) ([016ff42](https://github.com/inite-ai/inite-brain-service/commit/016ff42f4f8e812afb66c4f06d30337d3f53bcbc))
* **extraction:** state_change binds to the state HOLDER, not the transitioned object ([#431](https://github.com/inite-ai/inite-brain-service/issues/431)) ([330dd6e](https://github.com/inite-ai/inite-brain-service/commit/330dd6e0f5c3a4764af736f4eb1012dfde6269f1))
* **extractor:** deterministic flag-default harvest - k08 flag-transition was an LLM-redraw lottery ([#461](https://github.com/inite-ai/inite-brain-service/issues/461)) ([3b983b0](https://github.com/inite-ai/inite-brain-service/commit/3b983b07a3fafa00b4bde2b356785ead18eac3e1))
* **extractor:** rate-limit phrasing in literal harvest + ownership fewshot for code_memory ([#445](https://github.com/inite-ai/inite-brain-service/issues/445)) ([7120205](https://github.com/inite-ai/inite-brain-service/commit/71202053dc77e6039e3d07dd865447077b38538c))
* **extractor:** run harvest lanes on no-entity and replay-skip turns ([#449](https://github.com/inite-ai/inite-brain-service/issues/449)) ([7e5e5bd](https://github.com/inite-ai/inite-brain-service/commit/7e5e5bdeb8e64802476715bc3205a5cbc26e689b))
* **facts:** open the cosine gate for promoted single_active mention slots ([#455](https://github.com/inite-ai/inite-brain-service/issues/455)) ([ba169ba](https://github.com/inite-ai/inite-brain-service/commit/ba169baa0e3718aa703d556c323253f2e1ddc580))
* **facts:** per-user scope on timeline/competing reads + direct-fact conflict formation ([#417](https://github.com/inite-ai/inite-brain-service/issues/417)) ([1f99d16](https://github.com/inite-ai/inite-brain-service/commit/1f99d16682642a53da8b6fd70d88b05e95bc5455))
* **facts:** temporal tiebreaker — updates supersede, contradictions compete ([#465](https://github.com/inite-ai/inite-brain-service/issues/465)) ([27e1fef](https://github.com/inite-ai/inite-brain-service/commit/27e1fef3374cfd917d8056f3a56e1001831b815c))
* **fovea:** route L3 through the answer-integrity gate ([#341](https://github.com/inite-ai/inite-brain-service/issues/341)) ([b45bd08](https://github.com/inite-ai/inite-brain-service/commit/b45bd08294bfeb39f51ac4db347a998d896c7f84))
* **gdpr:** atomic entity erase via client transaction + idempotent requestId; correct the non-firing DB-fence claim (R4) ([#357](https://github.com/inite-ai/inite-brain-service/issues/357)) ([0dfaf78](https://github.com/inite-ai/inite-brain-service/commit/0dfaf784617b031b9c72f33905b56e5b89c1cd72))
* **gdpr:** cascade forget through source documents, chunks, candidates and indexer runs ([#384](https://github.com/inite-ai/inite-brain-service/issues/384)) ([bed07d7](https://github.com/inite-ai/inite-brain-service/commit/bed07d784c63227d6a80903b960c9becf47bf398))
* **hardening:** stable BFF error code, N/A community count, documented e2e forceExit (R3 P2) ([#345](https://github.com/inite-ai/inite-brain-service/issues/345)) ([345c1ab](https://github.com/inite-ai/inite-brain-service/commit/345c1ab58f84c27a4e7099345c95acb75442ee4a))
* **ingest:** user-scoped mentions through the document route ([#462](https://github.com/inite-ai/inite-brain-service/issues/462)) ([eba257f](https://github.com/inite-ai/inite-brain-service/commit/eba257fb651a05027037df61bbf4e447cdc9842d))
* **mcp:** gate MCP resources with the same ABAC/grant + error sanitization as tools ([#336](https://github.com/inite-ai/inite-brain-service/issues/336)) ([0d6a82b](https://github.com/inite-ai/inite-brain-service/commit/0d6a82b1b88da55cf26c71179410e74b360732a2))
* **mri:** honest cells — fail-closed recorder, windowed counters, evidence-gated premise, cache-hit accounting (R3 P1) ([#346](https://github.com/inite-ai/inite-brain-service/issues/346)) ([2b79399](https://github.com/inite-ai/inite-brain-service/commit/2b793999480669e4472a771f9f135f0bbd1e5659))
* **mri:** honest cells — terminal-outcome proxy, upper-bound cost, pending latency, fail-closed recorder, exposed premise ([#343](https://github.com/inite-ai/inite-brain-service/issues/343)) ([88bb3cd](https://github.com/inite-ai/inite-brain-service/commit/88bb3cd1c954eaaa9fd53eb3662c90692dad9005))
* **privacy:** mixed-user derived rows carry userIds and fail closed behind a fence ([#387](https://github.com/inite-ai/inite-brain-service/issues/387)) ([744dca4](https://github.com/inite-ai/inite-brain-service/commit/744dca4be173646d2145d38ef79cc4c82616aa95))
* **search:** confidence-gate the hard lang filter (k07) + hermetic code-memory k10 corpus ([#456](https://github.com/inite-ai/inite-brain-service/issues/456)) ([e072a61](https://github.com/inite-ai/inite-brain-service/commit/e072a61141a980d92ddeae3fde3bba941866e692))
* **seo:** route catalogue equity to the parent, and unstick server.json version ([#424](https://github.com/inite-ai/inite-brain-service/issues/424)) ([f17f340](https://github.com/inite-ai/inite-brain-service/commit/f17f340bdcdb70560870f6e704f82747ed2c3190))
* **stats:** user-scope overview counts for userId-pinned callers (F3) ([#335](https://github.com/inite-ai/inite-brain-service/issues/335)) ([63de4f8](https://github.com/inite-ai/inite-brain-service/commit/63de4f865f8d85de73309cec7f15aee9a1a3ffc3))
* **strategy:** active strategies immutable to trajectory capture — candidate revision + unverified evidence ref (R3 P1) ([#349](https://github.com/inite-ai/inite-brain-service/issues/349)) ([b5af977](https://github.com/inite-ai/inite-brain-service/commit/b5af9771737a72395755532e4cc790a912013259))

## [2.1.0](https://github.com/inite-ai/inite-brain-service/compare/v2.0.0...v2.1.0) (2026-08-23)


### Features

* **auth:** hierarchical scope-tag foundation — scope column + parity-proven visibility evaluator (default-off) ([#316](https://github.com/inite-ai/inite-brain-service/issues/316)) ([8e2af77](https://github.com/inite-ai/inite-brain-service/commit/8e2af77a77783b92cf3e641180f29bf4032ebfc4))
* **db:** computed views for tenant counters behind STATS_VIEWS_ENABLED ([95cf3bb](https://github.com/inite-ai/inite-brain-service/commit/95cf3bbdd23546194b96a83c5e1cdcf1b80b1bfa))
* **db:** validate stack on SurrealDB 3.2.4, bump CI/dev pins, add prod cutover runbook ([d5ee2a1](https://github.com/inite-ai/inite-brain-service/commit/d5ee2a16a0760cc9aec42e07cbbc768bbd21f945))
* **db:** write-time derived-staleness event (0089) — closes the 0072 nightly-drain hole ([9a8bcdf](https://github.com/inite-ai/inite-brain-service/commit/9a8bcdf775ecb5fcd5869159d455ccb1565fc53a))
* **provenance:** char-span grounding quotes — deriver emit + mechanical anchoring + provenance API spans ([#310](https://github.com/inite-ai/inite-brain-service/issues/310)) ([4125f7b](https://github.com/inite-ai/inite-brain-service/commit/4125f7b8381d881f0dba373af643adb0b8fabd27))
* **search:** trace-derived usage ranking factor — readCount as a bounded, default-off ranking signal ([#314](https://github.com/inite-ai/inite-brain-service/issues/314)) ([ee14fe6](https://github.com/inite-ai/inite-brain-service/commit/ee14fe6e50334c1c4b1c1e80d2a433784ebaee56))
* **security:** memory-injection red-team suite + opt-in ingest unicode sanitization ([#312](https://github.com/inite-ai/inite-brain-service/issues/312)) ([4a05c5c](https://github.com/inite-ai/inite-brain-service/commit/4a05c5c74ef2646ab900b75722558079ec828979))
* **staleness:** 0089 fact_staleness event — write-time derived-fact marking ([f1b8cab](https://github.com/inite-ai/inite-brain-service/commit/f1b8cab48b4cf9ecac06583aea00b70e22c1a4f7))
* **stats:** 0088 computed count() views for tenant counters behind STATS_VIEWS_ENABLED ([3bc1187](https://github.com/inite-ai/inite-brain-service/commit/3bc1187a7b5d8383320e515641a9fd3a82842f35))
* **strategy:** ReasoningBank-shape strategy-memory lane — separate store, k=1 advisory retrieval, distill + lifecycle cron ([#313](https://github.com/inite-ai/inite-brain-service/issues/313)) ([7a83ba4](https://github.com/inite-ai/inite-brain-service/commit/7a83ba4aab82ad062bdcae3ec2ceb9902b786f9b))
* **synthesize:** fact-lifecycle-gated answer cache — exact-match serving with check-on-read invalidation ([#311](https://github.com/inite-ai/inite-brain-service/issues/311)) ([51ebb53](https://github.com/inite-ai/inite-brain-service/commit/51ebb5357bafd25313d570d2a155bcfcedef682c))
* **synthesize:** L3 confidence-gated escalation — full-session raw-context generation on verifier failure ([#315](https://github.com/inite-ai/inite-brain-service/issues/315)) ([f12f2b2](https://github.com/inite-ai/inite-brain-service/commit/f12f2b282a4e638035fd820210fffd11bc7abe2f))

## [2.0.0](https://github.com/inite-ai/inite-brain-service/compare/v1.1.0...v2.0.0) (2026-08-22)


### ⚠ BREAKING CHANGES

* **deriver:** atomic derive — staging namespace, per-(tenant,version) lease, DELETE-then-UPDATE flip (audit 2026-08-19 P1)

### Features

* **deriver,synthesize:** DERIVER_DATE_RESOLVE + RETRIEVAL_ENUM_STRICT (default-off) ([211db52](https://github.com/inite-ai/inite-brain-service/commit/211db528aaf36f687c58db87d3f6d2c30637010e))
* **deriver:** DERIVER_ASPECT_ROLLUPS — mechanical per-(entity, aspect) list-facts (default-off) ([0640e21](https://github.com/inite-ai/inite-brain-service/commit/0640e21663bf5a7c9bb4c662dae19db50c3e1cc3))
* **deriver:** DERIVER_DATE_AUDIT post-pass + reasoning-model call params (default-off) ([0266294](https://github.com/inite-ai/inite-brain-service/commit/02662945a4721c045610adabe9eb383136cd5f6d))
* **deriver:** DERIVER_DATE_RESOLVE — V12 §3 occurred_on anti-collapse rules (default-off) ([b91c147](https://github.com/inite-ai/inite-brain-service/commit/b91c1471fb6395a06462fbb28af23a075c466178))
* **deriver:** V13 write-side legs — date audit, aspect rollups, reasoning-model deriver (default-off) ([d64e135](https://github.com/inite-ai/inite-brain-service/commit/d64e135441bddfab88cbc804e98ab4393f87a837))
* **digest:** per-user policy metadata on conversation_digest (V11 item 10) ([64439ab](https://github.com/inite-ai/inite-brain-service/commit/64439ab66fcfbea37cc5095cee87454bf18d78b3))
* **facts:** fact read + provenance API behind FACTS_API_ENABLED ([db65006](https://github.com/inite-ai/inite-brain-service/commit/db65006c405239d8ad501de413491616c980582c))
* **facts:** fact read + provenance API behind FACTS_API_ENABLED ([c4f46fd](https://github.com/inite-ai/inite-brain-service/commit/c4f46fdf817c660f718d96e61aa8db5b0795ec1e))
* **multiworld:** assistant lane v1.1 — exchange granularity (SeCom retrieval unit) ([74ce256](https://github.com/inite-ai/inite-brain-service/commit/74ce2568b8c4bb1f9b96a7b8f661e02dea6897b9))
* **multiworld:** typed projections over one substrate — multi-pin read, typed derive, assistant lane, facts-as-keys (all default-off) ([8b22c73](https://github.com/inite-ai/inite-brain-service/commit/8b22c73862940a9f661be4f2fefe0042b28f607f))
* **multiworld:** typed projections over one substrate (multi-pin read, typed derive, assistant lane, facts-as-keys) ([92ec440](https://github.com/inite-ai/inite-brain-service/commit/92ec440dcddc227a93487055dcad19f9895739d5))
* **retrieval:** genre preset layer — measured defaults per RETRIEVAL_GENRE ([84e60ae](https://github.com/inite-ai/inite-brain-service/commit/84e60ae1cba8c109d353e5214070443d552f6c57))
* **search,synthesize:** fact-level cross-encoder rerank + mention-date fact lines (default-off) ([e0208b0](https://github.com/inite-ai/inite-brain-service/commit/e0208b086d190ffc9c291aecfbf71fe57f407622))
* **search,synthesize:** fact-level cross-encoder rerank + mention-date fact lines (default-off) ([d52cec2](https://github.com/inite-ai/inite-brain-service/commit/d52cec2125b4408c40eefa6e0ad195be158c3e12))
* **search:** genre preset layer for RetrievalProfile ([4c35b32](https://github.com/inite-ai/inite-brain-service/commit/4c35b32961085f7ed09f8e192c3b1d2475bd0616))
* **synthesize:** RETRIEVAL_ENUM_STRICT — §8 item 3 enumeration scope discipline (default-off); runner --guardrails override ([b11abc4](https://github.com/inite-ai/inite-brain-service/commit/b11abc4cbb5eba7d6eb081832a9ca86015911333))
* **users:** rolling user profile API behind USER_PROFILE_API_ENABLED ([dcf5843](https://github.com/inite-ai/inite-brain-service/commit/dcf58433b90a9ef0ef5cbb405a4390abb50b203b))
* **users:** rolling user profile API v1 (deterministic, no LLM calls) ([c9c94bf](https://github.com/inite-ai/inite-brain-service/commit/c9c94bf601229a55c9fb085351088b51955bd4f1))
* **v13:** ten default-off levers from the memory research pass — raw-window, event-time grounding, compose pass, scene traces, search loop, and answer-side frames ([ec8f8ff](https://github.com/inite-ai/inite-brain-service/commit/ec8f8ff7cc0730dfa06573738241298ecdd23de1))
* **v13:** ten default-off memory levers from the research pass ([393cadb](https://github.com/inite-ai/inite-brain-service/commit/393cadb5946e8771cfa29a6c4f2e5322ff7d38fc))


### Bug Fixes

* **audit-2026-08-19:** secondary-search filter inheritance, ABAC projections, scoped-pool re-auth, digest lifecycle, V13 edge cases ([208ac72](https://github.com/inite-ai/inite-brain-service/commit/208ac7278b11ad3b7fae476878a037845f6c5e6b))
* **audit-2026-08-21 P0:** mention ingest carries per-user scope end to end ([40708d3](https://github.com/inite-ai/inite-brain-service/commit/40708d3de95249932467c5d3891ee6eb035bb356))
* **audit-2026-08-21:** read-set lifecycle guard, scoped fail-closed, secondary DTO axes, lane budget + v1 revert, jest worktree scan ([f2625f8](https://github.com/inite-ai/inite-brain-service/commit/f2625f8f93d260706ab1158524cdb4d84eeec99f))
* **audit:** per-user digest policy metadata, 0085 lifecycle suite, hermetic unit split ([e8224b6](https://github.com/inite-ai/inite-brain-service/commit/e8224b600b420fa9a91755e27e12006161961618))
* **contracts:** close the wire-contract tails — full retrieval-profile read-back, facts + user-profile in OpenAPI ([d23604d](https://github.com/inite-ai/inite-brain-service/commit/d23604dfe1f16a4849a1a866301da8823cbc979d))
* **contracts:** full retrieval-profile read-back + facts/user-profile OpenAPI coverage ([9710942](https://github.com/inite-ai/inite-brain-service/commit/9710942671e18289c8f3ccc378276154c3f3402e))
* **deriver,search:** fail-closed grounding scope, per-run staging fencing, trust band default off ([5f6a9c3](https://github.com/inite-ai/inite-brain-service/commit/5f6a9c3a8f226bec517d99b1cea30cee1fbe99ea))
* **deriver,search:** fail-closed grounding scope, per-run staging fencing, trust band default off ([53e4d48](https://github.com/inite-ai/inite-brain-service/commit/53e4d486bfd838e0d0cc0c69bf8eaba0ebd9f46c))
* **deriver,synthesize:** apply the /code-review 284 findings before the armK/armL runs ([d0b27b5](https://github.com/inite-ai/inite-brain-service/commit/d0b27b5864641f54572c8654f9635a740a1b320c))
* **deriver,users:** audit importants — lease fencing, single-transaction flip, strict profile scope ([f1ea1df](https://github.com/inite-ai/inite-brain-service/commit/f1ea1df72ee654c48e611458d15ca78c1a932351))
* **deriver,users:** lease fencing, single-transaction flip, strict profile scope ([fb93ea8](https://github.com/inite-ai/inite-brain-service/commit/fb93ea8200d66d45a462fdd69e009b22934c2632))
* **deriver:** atomic derive — staging namespace, per-(tenant,version) lease, DELETE-then-UPDATE flip (audit 2026-08-19 P1) ([63b5bc9](https://github.com/inite-ai/inite-brain-service/commit/63b5bc963cf987c0654fa36430dc113717626673))
* **deriver:** rollup group key separator — a stray NUL byte stood in for the delimiter ([999a38d](https://github.com/inite-ai/inite-brain-service/commit/999a38d58ecc0cfdd3f7e979b04cf68a1615ed0b))
* **deriver:** staging namespace + leader lease + transactional flip for atomic world builds (audit P1) ([04bfc0f](https://github.com/inite-ai/inite-brain-service/commit/04bfc0fec21334a095b9e15bd1b2fe99c6577796))
* **landing:** the footer links that pointed nowhere ([2f8ae2d](https://github.com/inite-ai/inite-brain-service/commit/2f8ae2d52ab244cd4253e4adef074a0644441631))
* **landing:** the footer links that pointed nowhere ([935995b](https://github.com/inite-ai/inite-brain-service/commit/935995badce6764ab69d7d92a792058a59359308))
* **landing:** the product declared its parent company instead of itself ([90671a9](https://github.com/inite-ai/inite-brain-service/commit/90671a9818f9c5ca455c3856b85dd2cc434e0144))
* **security,search:** release blockers — derive user scope, retract ownership, rerank trust band ([ae869f6](https://github.com/inite-ai/inite-brain-service/commit/ae869f64bfc10e3bf99c83b4a6f25443f62b0ff6))
* **security,search:** three release blockers — derive user scope, retract ownership fence, rerank trust band ([e01f0af](https://github.com/inite-ai/inite-brain-service/commit/e01f0afbc3155c0d23c3a368de3e5f0384f3ef7f))
* **synthesize:** reasoning-model call params for the generator — SYNTHESIZE_MODEL=gpt-5-* no longer reads as 100% generator_error ([fdc1124](https://github.com/inite-ai/inite-brain-service/commit/fdc1124184d3da7b48bd9728125dda86dd55512f))

## [1.1.0](https://github.com/inite-ai/inite-brain-service/compare/v1.0.0...v1.1.0) (2026-08-15)


### Features

* **eval:** false-premise scenarios + hallucination-resistance metric ([a634e4d](https://github.com/inite-ai/inite-brain-service/commit/a634e4d3313e8c8bb7e7b5024677f83030784bce))


### Bug Fixes

* **deps:** dedupe yaml@2.9.0 lockfile blocks left by textual dependabot merges ([64d9172](https://github.com/inite-ai/inite-brain-service/commit/64d9172ab318583ee5bc9ff08c310b8ca3ed08ea))
* **deps:** dedupe yaml@2.9.0 lockfile blocks left by textual dependabot merges ([fe7b1c1](https://github.com/inite-ai/inite-brain-service/commit/fe7b1c1379b8fd686c3673b4e5773e004db31d17))
* **search:** edge-expansion default OFF after measured-null ablation + alpha-0 parser fix ([3f3cb56](https://github.com/inite-ai/inite-brain-service/commit/3f3cb56dacacc96deeddbc3062758e84a43547e6))
* **search:** edge-expansion default OFF after the measured-null ablation + alpha-0 parser fix ([3a0ec1c](https://github.com/inite-ai/inite-brain-service/commit/3a0ec1c08e2aee9fc54f3bdafc3dfda20000763f))

## [1.0.0](https://github.com/inite-ai/inite-brain-service/compare/v0.8.1...v1.0.0) (2026-08-15)


### ⚠ BREAKING CHANGES

* **extraction:** S4 — one extraction pipeline profile + one write primitive
* **engine:** S3 — RetrievalProfile object + first-class Lane registry
* **engine:** S2 — fold the default-on winners into the single path
* **engine:** S1 — delete measurement-killed forks, code paths included

### Features

* **admin:** aspect aggregate composer over per-entity facts (Lane C) ([88b08ad](https://github.com/inite-ai/inite-brain-service/commit/88b08adafd0d60a8f25aaf75cebc7f8dd3311722))
* **admin:** DERIVER_DIGEST — rolling conversation digest, write side (V12 §2, graphiti saga port) ([cc3c6d3](https://github.com/inite-ai/inite-brain-service/commit/cc3c6d37ec50ef1baf4da26037682ac830850832))
* **admin:** DERIVER_MENTION_STAMP — per-fact mention anchor (V12 §1, graphiti reference_time port) ([2c615c9](https://github.com/inite-ai/inite-brain-service/commit/2c615c98a9e262c2b0f81161a6b820ad12dd2e17))
* **admin:** topic-arc composer — summary_arc_* observations (V9 §3) ([93b7ea2](https://github.com/inite-ai/inite-brain-service/commit/93b7ea24379a74d3d7b72710da1f80101b45e69b))
* **admin:** version-aware aspect aggregates for pinned derived worlds (R4) ([328acfc](https://github.com/inite-ai/inite-brain-service/commit/328acfc2792255a1e1ac88c43a792b07e1d41d1c))
* **agent-qa:** agent-in-loop QA — ReAct loop over memory search (/v1/answer) ([fafc96e](https://github.com/inite-ai/inite-brain-service/commit/fafc96eed84f5786c588cb643d1a0a96df31ad97))
* **agent-qa:** escalation routing — one-shot first, loop only on weak answers (R3b) ([da076de](https://github.com/inite-ai/inite-brain-service/commit/da076de0703adf0b26132b0e2ba42ff2c58f79d1))
* **agent-qa:** sharper answer contract — aggregation, single-hop directness ([d5bfb10](https://github.com/inite-ai/inite-brain-service/commit/d5bfb10f4c7ebecd7fe5b347c621ff6653b53ac3))
* **agent-qa:** V2 tool set — masked search, timeline enumerator, transcript grep (R3) ([f7b531d](https://github.com/inite-ai/inite-brain-service/commit/f7b531d162105d094b360d8b43c08f20acc0b70d))
* **derive:** completion pass + truncation guard (deriver recall) ([21a1696](https://github.com/inite-ai/inite-brain-service/commit/21a1696471bdad4d0283e1da16d95e623f60861f))
* **derive:** derived-world lifecycle (DERIVER_SLOT_SEMANTICS) + resolver NONE-fence ([134b455](https://github.com/inite-ai/inite-brain-service/commit/134b455a7ea00a49a6589d9e9654b276de0517d5))
* **deriver:** E3a assistant-content propositions (DERIVER_ASSISTANT_CONTENT) ([90976be](https://github.com/inite-ai/inite-brain-service/commit/90976be78da4abe72444661717b97ff020d4b318))
* **derive:** volume-neutral salience grading turn (DERIVER_SALIENCE_STAMP v2) ([c3547f6](https://github.com/inite-ai/inite-brain-service/commit/c3547f652ddc1db7bda3e68dab768f70ec045b34))
* **driver:** surface 3 — projection registry + public rebuild verb (PROJECTIONS_API_ENABLED) ([d919f71](https://github.com/inite-ai/inite-brain-service/commit/d919f71954f3ac0018994e1d2479c70ed3885984))
* **driver:** surface 4 — new-episode webhook push (EPISODE_SUBSCRIPTIONS_ENABLED) ([5da6bb7](https://github.com/inite-ai/inite-brain-service/commit/5da6bb7484325fd83652dfea94e484f89b2d886e))
* **engine:** V10 — grounded fixes from the V9 diagnosis set ([8834593](https://github.com/inite-ai/inite-brain-service/commit/8834593bc33a7b57d611c2c24df8036f39a5ca64))
* **engine:** V4 carried fixes — derive failure propagation, W2/W4 read-path work, S5.2 shrink ([77badab](https://github.com/inite-ai/inite-brain-service/commit/77badab3f51df042d687aed1dbf6b8e5966337e0))
* **engine:** V9 ALL-IN on BEAM — lifecycle, mention-scan, topic arcs, abstention, salience v2 ([04b0d5d](https://github.com/inite-ai/inite-brain-service/commit/04b0d5de9823bb221e07111b91087e26c2e886c0))
* **engine:** verbatim-recall evidence + date/lexicon engine defaults (2026-08 wave) ([9b1064b](https://github.com/inite-ai/inite-brain-service/commit/9b1064bfcc9cca9f4a4d20ef3ccaebc4956f437f))
* **entities:** entity-name autocomplete over the edge-ngram prefix index ([68ac370](https://github.com/inite-ai/inite-brain-service/commit/68ac3703b4b65c4811c96ac33f407984a3a4cc64))
* **episodes:** public episodes API + NDJSON export (EPISODES_API_ENABLED) ([2148631](https://github.com/inite-ai/inite-brain-service/commit/21486313e64a337123234aad0fa22ec189655c64))
* **eval:** --persona-hint flag for first-person world axes (measured null on BEAM) ([1be8c7f](https://github.com/inite-ai/inite-brain-service/commit/1be8c7f286dd3455f586c899769dd7a2ed3a259f))
* **eval:** --sample-offset selects held-out LoCoMo conversation blocks ([a3f8ad2](https://github.com/inite-ai/inite-brain-service/commit/a3f8ad263037982f10f918bac792c8e7863d3d38))
* **eval:** BEAM official nugget judge (--nugget-judge) with protocol-bug fixes ([0d0eb80](https://github.com/inite-ai/inite-brain-service/commit/0d0eb80a8aa981bf2b7ea40fe1b126ebdd288e1a))
* **eval:** BEAM scale-decay axis + resumable full-run harnesses ([7bb6b36](https://github.com/inite-ai/inite-brain-service/commit/7bb6b3645b6cf66d8a631a451c544362de684932))
* **eval:** LongMemEval-S harness — the capacity axis + token accounting ([6b57005](https://github.com/inite-ai/inite-brain-service/commit/6b5700593503f6315aa802f66b60a7e6b340f13b))
* **eval:** offline BEAM nugget re-scorer — the V11 §1 calibration tool ([d14ebb9](https://github.com/inite-ai/inite-brain-service/commit/d14ebb9ddc928a7ed477bd5972bb709d8bb9f45b))
* **eval:** offline tau_norm re-scorer + ladder results doc (B0 base, B1 loser) ([23525bf](https://github.com/inite-ai/inite-brain-service/commit/23525bfa595093aefeb7140f4e417d6ac23bc5c7))
* **eval:** paired McNemar + report summary tools for BEAM legs ([c4db865](https://github.com/inite-ai/inite-brain-service/commit/c4db865efd04f503f421da37f197dedb11c791c8))
* **eval:** V1 — self-describing report headers (git SHA + resolved profile) ([31a9f48](https://github.com/inite-ai/inite-brain-service/commit/31a9f481bba9468440eb2582ba0fa8a6101e6a8e))
* **extractor:** E3b object normalization — clean value alongside the grounded span ([1bfa08f](https://github.com/inite-ai/inite-brain-service/commit/1bfa08f4c0d6ec762a80be8bca61881e4597da89))
* **facts:** fn::cascade_retract — atomic derivedFrom cascade as a stored fn ([8a0790b](https://github.com/inite-ai/inite-brain-service/commit/8a0790bc2c40e4085fd9b72586ebb56cb8e0f55b))
* **gates:** S5.1 flag-budget gate — engine-behavior flags locked to a golden file ([31eec33](https://github.com/inite-ai/inite-brain-service/commit/31eec335ddc02b1450f06f4e4942b5634e0db61d))
* **gates:** S5.2-6 — env boundary, boolean idiom, layering, dead exports, lane registry ([8d8e7bf](https://github.com/inite-ai/inite-brain-service/commit/8d8e7bfd12e52405cc7a9d3fb4ad536372618458))
* **ingest:** contextual fact embedding (flag-gated, needs re-ingest) ([8e98e7a](https://github.com/inite-ai/inite-brain-service/commit/8e98e7abc4fc82dd2fc8e08e95aa462308a367cd))
* **ingest:** day-granular slot supersede + separate slot cosine gate — 0084 (V10 §1) ([0c017e7](https://github.com/inite-ai/inite-brain-service/commit/0c017e7fd962c741554a673e47f734140ef7d4c4))
* **ingest:** dialogue-mode extraction + batched fact resolution ([d8ca7fe](https://github.com/inite-ai/inite-brain-service/commit/d8ca7fe2ae2680effd35703983d49ba5d412d1e2))
* **ingest:** event-time extraction — validFrom from the clause, not the message ([206fa33](https://github.com/inite-ai/inite-brain-service/commit/206fa3337f1ec6ced46f633c511351fc775e92fb))
* **ingest:** speaker coreference — attribute first-person facts to speaker ([3ead6b7](https://github.com/inite-ai/inite-brain-service/commit/3ead6b75d8a1e36452db798b4d0feda15f46bdca))
* **locomo:** LLM-as-judge scoring mode ([391d733](https://github.com/inite-ai/inite-brain-service/commit/391d733130899bc564b9a9db349cc070214129d8))
* **locomo:** official-protocol scoring (cat1-4 headline, cat5 abstention) ([289ff4b](https://github.com/inite-ai/inite-brain-service/commit/289ff4b6d3417488692e81c352e9d02b6e4bb683))
* **memory:** derived worlds as forks — live-pin guard, atomic flip, residual GC ([9ef07a2](https://github.com/inite-ai/inite-brain-service/commit/9ef07a2444b8b7f13a785346db61b1a7932ee27b))
* **memory:** dialogue-mode new files — recompose, LIVE subs, facet routing, changefeed-row ([81b0adf](https://github.com/inite-ai/inite-brain-service/commit/81b0adf42fb8227bfa974a4392096ca467ba302a))
* **memory:** session-window deriver + versioned derivation namespaces (P3 v1) ([acb5c0b](https://github.com/inite-ai/inite-brain-service/commit/acb5c0b1426d82bc3f8f5c72655d362826340b3a))
* **retrieval:** V11 session — coverage-lane lexical OR-rewrite, KNN idiom fix, digest stack, edge-read fence ([fd89653](https://github.com/inite-ai/inite-brain-service/commit/fd896538b914cbcd7bb77a0dd40038d3a1f7e03e))
* **scoring:** importance/salience scoring — DERIVER_SALIENCE_STAMP + RETRIEVAL_SALIENCE_SCORING ([#262](https://github.com/inite-ai/inite-brain-service/issues/262)) ([39c48f4](https://github.com/inite-ai/inite-brain-service/commit/39c48f47bdfb6cd8e890450b2608420a6ed1a546))
* **search,synthesize:** HNSW dense legs for the coverage scan lanes (V11 §5 scale gate) ([fa3f085](https://github.com/inite-ai/inite-brain-service/commit/fa3f0852fddd1d8a13a3934e09c3fa0b4fb33ec1))
* **search:** BM25 match snippets via search::highlight (flag-gated) ([01c9966](https://github.com/inite-ai/inite-brain-service/commit/01c99664e7adb569c76435533f9a70ba77a69714))
* **search:** chatter demotion + fact-window shaping (flag-gated, default-safe) ([d94a42e](https://github.com/inite-ai/inite-brain-service/commit/d94a42e1a670e90312509f732cd1201172f073e3))
* **search:** combined vector+graph candidate-gen in one SurrealQL query ([ad5c4c6](https://github.com/inite-ai/inite-brain-service/commit/ad5c4c6570988c1132d35e559187e0ace11fdf43))
* **search:** entity-expansion second retrieval (profile entityExpansion) ([95ad3ae](https://github.com/inite-ai/inite-brain-service/commit/95ad3aeffe1ef364f3274987d88924751a8246f4))
* **search:** L0 segment lane — verbatim segments as first-class retrieval units (R1) ([ceffb77](https://github.com/inite-ai/inite-brain-service/commit/ceffb77ff7021fbf5feec74242f0c58fe59eb63b))
* **search:** qualified insight lane — RETRIEVAL_INSIGHT_EVIDENCE (off|routed), default off ([#258](https://github.com/inite-ai/inite-brain-service/issues/258)) ([32dbd18](https://github.com/inite-ai/inite-brain-service/commit/32dbd1824a40896dc3fcf5625cd7d1f738f66632))
* **search:** read-path Phase A — fact-centric ranking, occlusion, evidence-union ([323a57a](https://github.com/inite-ai/inite-brain-service/commit/323a57a2177a27e03ed3f150b28db2dba9e2b9e9))
* **search:** temporal overlap boost via profile temporalMode ([5017c6b](https://github.com/inite-ai/inite-brain-service/commit/5017c6b80b065d830364b93996598f6e64359184))
* **search:** verbatim routing by question shape + segment prompt budget ([f8db9f3](https://github.com/inite-ai/inite-brain-service/commit/f8db9f34889071ec4ce97f02111609b64474739f))
* **search:** verbatim segments as a scored fusion leg (profile 'fused') ([813f6fa](https://github.com/inite-ai/inite-brain-service/commit/813f6fa51a09429d1554542d217d508a1664f0cc))
* **synthesize:** answer-level abstention mode — abstentionCalibration='verifier' ([00a856e](https://github.com/inite-ai/inite-brain-service/commit/00a856eff845bf43f386f2f0c4913ae7ad29a854))
* **synthesize:** conflict frame v3 — pair classification (denial hedge / value commit) ([93aa9bf](https://github.com/inite-ai/inite-brain-service/commit/93aa9bfb9aee5826d4907e7a3e84f598a4227b9b))
* **synthesize:** date-arbitrated conflict frame — V10 §2b (updateStoryRendering) ([f334fb5](https://github.com/inite-ai/inite-brain-service/commit/f334fb58b300717047b95784382ed8a622c406b7))
* **synthesize:** mention-scan timeline mode + memory-coverage abstention (V9 §2 + §4) ([66f7340](https://github.com/inite-ai/inite-brain-service/commit/66f7340cb62978445ca22acf3ba38012caf1c58f))
* **synthesize:** minicheck abstention arm (V11 §2 arm b) — local NLI judge ([924d284](https://github.com/inite-ai/inite-brain-service/commit/924d284722b6996a9d8386d95a8dcdaa0f15ae67))
* **synthesize:** never-abstain 'answer' guardrail mode for QA settings ([266cd1d](https://github.com/inite-ai/inite-brain-service/commit/266cd1db36b4562477a403a3789beb2556239c3e))
* **synthesize:** ordering frame + aspect dedup — orderingFrame (V10 §3) ([c0d1d9f](https://github.com/inite-ai/inite-brain-service/commit/c0d1d9f15b7dab89c693cfec5dec03da6789acfd))
* **synthesize:** provenance lane — quote source turns of evidence facts (A1) ([7fab2f1](https://github.com/inite-ai/inite-brain-service/commit/7fab2f1d3fb2444cd8f28189cce4afcecc118d84))
* **synthesize:** query-time arc assembly — insightEvidence='query_arc' (V10 §4) ([f254010](https://github.com/inite-ai/inite-brain-service/commit/f25401042e1c1ef4cc8b25efe91002f1fdf21eaa))
* **synthesize:** RETRIEVAL_COVERAGE_LEX_MODE — lexical-leg OR-rewrite for the coverage scan lanes (V11 A2) ([b0704ed](https://github.com/inite-ai/inite-brain-service/commit/b0704ed17b0c5dab2f7f4666f99b57483f0bc93a))
* **synthesize:** RETRIEVAL_DIGEST_EVIDENCE — digest lane, read side (V12 §2) ([b5e5d95](https://github.com/inite-ai/inite-brain-service/commit/b5e5d9527edf8991498caaae7d253392f613bcb4))
* **synthesize:** router lexicon v2 — gaps measured live on the LME-500 leg ([d167c9c](https://github.com/inite-ai/inite-brain-service/commit/d167c9cdc41b702321fbb21ffae0c5397a83437b))
* **synthesize:** SYNTHESIZE_LANES_DISABLED — per-lane ablation for the typed dispatcher ([a2b9dfb](https://github.com/inite-ai/inite-brain-service/commit/a2b9dfbf213a4936f829dd1cd40dde25eec8849f))
* **synthesize:** T1 typed dispatch — temporal-distance lane, arithmetic in code ([cafc790](https://github.com/inite-ai/inite-brain-service/commit/cafc7907242ec01cb2deffd951a827bc016b2854))
* **synthesize:** T1b event-interval table + harness asOf policy ([6ece933](https://github.com/inite-ai/inite-brain-service/commit/6ece93339637a0d28a7c164dbcc162da5f19bd75))
* **synthesize:** T2 enumeration + T3 contradiction lanes of typed dispatch ([0b41153](https://github.com/inite-ai/inite-brain-service/commit/0b411538ccd4f77623448cfe8b60c5242e938156))
* **synthesize:** T2b first-mention enumerator for mention-order questions ([fbacaf9](https://github.com/inite-ai/inite-brain-service/commit/fbacaf92985616c1c6844787f991a35bb4a89dbe))
* **synthesize:** T4 preference, T5 recency arbitration, T6 summary lanes — dispatcher complete ([a06f629](https://github.com/inite-ai/inite-brain-service/commit/a06f6294ecb9254ba728aafca16e08d87ff92b0d))
* **synthesize:** T6/T2 wide probe — PRF second retrieval for recall breadth ([cf11e6b](https://github.com/inite-ai/inite-brain-service/commit/cf11e6bfdc1b59f96d3faaf984a08c77fdc8c6b7))
* **synthesize:** T7 instruction lane — unconditional standing-instructions section ([dd7923b](https://github.com/inite-ai/inite-brain-service/commit/dd7923b00491ca1780b93ea54b6ace91fdb2ebe9))
* **synthesize:** timeline evidence for mention-order questions — RETRIEVAL_TIMELINE_EVIDENCE (off|routed) ([#266](https://github.com/inite-ai/inite-brain-service/issues/266)) ([e452112](https://github.com/inite-ai/inite-brain-service/commit/e45211232c360cefab7cf34e5e662dc6a272b1b3))
* **synthesize:** update-story rendering — updateStoryRendering (V10 §2) ([5602619](https://github.com/inite-ai/inite-brain-service/commit/560261977fbeeb81123d9c61e11db1f111569d32))
* **synthesize:** V4 carry tail — lane parallelism, one lane type system + leg results docs ([c214c27](https://github.com/inite-ai/inite-brain-service/commit/c214c27d02e95bef4ea8332bbfe648e462b5a757))
* **synthesize:** verifier topic-coverage audit — verifierTopicCoverage (V10 §5) ([c1d3ad3](https://github.com/inite-ai/inite-brain-service/commit/c1d3ad3ebee6f5670b78fb6c8f8d08ff06eea7fc))
* **synthesize:** verifierModel override (V11 §2 arm a) + reasoning-model verifier params ([57e4e6a](https://github.com/inite-ai/inite-brain-service/commit/57e4e6affc47f25d1547a4dc5e0750bcd414ee10))
* V7 profile points — verbatim routing, segment budget, deriver recall ([8b58984](https://github.com/inite-ai/inite-brain-service/commit/8b58984b8950923c40f78102adccc0ef6dc2c0eb))
* **write:** coined-predicate alias column + append_only default (W3) ([f737b4f](https://github.com/inite-ai/inite-brain-service/commit/f737b4fd385c0dfb5cdc757079ec20d3363dd9cd))
* **write:** coined-predicate alias column + append_only default (W3) ([17a6677](https://github.com/inite-ai/inite-brain-service/commit/17a6677ca9e7db93cdfc209c00e6c565c4006a03))


### Bug Fixes

* **admin:** bind operator_action ts as a Date on SurrealDB 3.x ([#256](https://github.com/inite-ai/inite-brain-service/issues/256)) ([d0c1eb2](https://github.com/inite-ai/inite-brain-service/commit/d0c1eb25cecbf74b388ba02b55a86737ade43cf4))
* **admin:** digest fold prompt-escape belt — prose-only rule + code/markup rejection ([9dac2c7](https://github.com/inite-ai/inite-brain-service/commit/9dac2c771eb1b0559c82cfff6ff6308e6a333c9d))
* **admin:** digest over-budget compress turn — the tail cap was eating the newest beats ([77b2903](https://github.com/inite-ai/inite-brain-service/commit/77b29037e512562079760f7b1a366cf6a3f23886))
* **admin:** operator_action audit write must omit null option fields ([22149b6](https://github.com/inite-ai/inite-brain-service/commit/22149b6accb850068dd6d2d0e695e97e6ec8484f))
* **admin:** operator_action audit write must omit null option fields ([3b9ed1a](https://github.com/inite-ai/inite-brain-service/commit/3b9ed1a375c660fb437a7c2b9783890a635e7510))
* **audit:** config guard, never-abstain floor, default-safe backfill, temporal date ([e1af0fd](https://github.com/inite-ai/inite-brain-service/commit/e1af0fdb80e9b514e572cc09d1d792697f02a2d1))
* **compaction:** W2 — compact inside the tenant live world, not across it ([dcad42c](https://github.com/inite-ai/inite-brain-service/commit/dcad42c9889d39f551c83ba5f5a7d00479663043))
* **composers:** atomic staging-swap for segments and aggregates ([1ef9188](https://github.com/inite-ai/inite-brain-service/commit/1ef918849ca574f19772f60032815b5f6991533b))
* **config:** W6 — one boolean idiom, catalogue truth gates, NUL-byte purge ([cdb213f](https://github.com/inite-ai/inite-brain-service/commit/cdb213f44aaec64ac97f6d7b6382adcbbca11b92))
* **deps:** sync pnpm-lock with chrono-node ^2.10.0 manifest bump ([8b22fe0](https://github.com/inite-ai/inite-brain-service/commit/8b22fe0b5524311c39c6f3fe5adbe8737418f7dd))
* **derive:** propagate derive failures instead of WARN+201 ([8b8d3ae](https://github.com/inite-ai/inite-brain-service/commit/8b8d3aea6bfba0df6b6e8b038c19bb5f91ba0ef6))
* **deriver:** W0 — gc keep-set from the registry, refuse on empty (audit [#8](https://github.com/inite-ai/inite-brain-service/issues/8)) ([8229ebe](https://github.com/inite-ai/inite-brain-service/commit/8229ebea0eaaf617ae4bd4e0a66b6ce2609a8c7a))
* **deriver:** W3 — derived rows carry the fields the read path assumes ([eff089a](https://github.com/inite-ai/inite-brain-service/commit/eff089a04e561e36b24283b7627a72a09f003bbf))
* **dreams:** fence every leg to the tenant's live derived world ([209c6b0](https://github.com/inite-ai/inite-brain-service/commit/209c6b0afa06ce158f4787d4dae3061615f8e0e7))
* **driver:** 0076 — FLEXIBLE goes after TYPE (3.x parser) ([268bb81](https://github.com/inite-ai/inite-brain-service/commit/268bb8176a122dbd4c542735c1bf0561699df7c9))
* **engine:** V10.5 audit wave — lane fixes, HNSW scan legs (V11 §5), refactors ([cd8e529](https://github.com/inite-ai/inite-brain-service/commit/cd8e5293ea50ef40cc2a3ef77f34d8b6c55a5d90))
* **eval:** ABSTAIN_RE covers the guardrail sentinel — LME abstention was 17/18, not 2/18 ([5db02fb](https://github.com/inite-ai/inite-brain-service/commit/5db02fbf3c923a22e986af173803376052b1428d))
* **eval:** LoCoMo ingest renders image captions into mention text ([0a0b2d2](https://github.com/inite-ai/inite-brain-service/commit/0a0b2d24c8fc7113e5939828c2cd51393b9fa9c8))
* **eval:** TenantClient on node:http — undici headers timeout killed live derive calls ([895cb16](https://github.com/inite-ai/inite-brain-service/commit/895cb167bfee72bbd75b50902db9526fa18b111c))
* **eval:** TenantClient retries transient failures with backoff ([6ca75ae](https://github.com/inite-ai/inite-brain-service/commit/6ca75ae835a78a315a96eb5c5c307c7eabf42dce))
* **extractor:** W3 — dedup keys on the subject, facet routing gated on its profile ([b6bea02](https://github.com/inite-ai/inite-brain-service/commit/b6bea02481d544f033b807ae5745b21d6278390f))
* **gdpr:** 0080 — tombstone fields for the L0 forget cascade counters ([89cfa0c](https://github.com/inite-ai/inite-brain-service/commit/89cfa0c8e8eaf82a02fd6e4c5a77de9768bf7be3))
* **ingest,admin:** audit wave — config hygiene + 0085 pairwise slot closure ([3bf46c7](https://github.com/inite-ai/inite-brain-service/commit/3bf46c777ba42d9bfe7de5ffd8c0ed188e9deaf0))
* **lint:** unblock [#270](https://github.com/inite-ai/inite-brain-service/issues/270) CI — import over require in ordering-frame spec, drop unused traceArtifact ([68b6141](https://github.com/inite-ai/inite-brain-service/commit/68b6141c0586c9a86a0b01576f75d1b0f847ef8a))
* **locomo:** coerce non-string gold answers so token-F1 doesn't crash ([d8526a2](https://github.com/inite-ai/inite-brain-service/commit/d8526a2381c40470891f258ed1946d5b20a10384))
* **locomo:** harness integrity — honest retry claim, drop provenance, cat5 errors ([aa98cee](https://github.com/inite-ai/inite-brain-service/commit/aa98cee139f5af33425f687f9f7b49c286a4bdda))
* **locomo:** resilient ingest — retry transient failures, don't abort the run ([b074b6a](https://github.com/inite-ai/inite-brain-service/commit/b074b6a71fc6bbfc8528d9f11a628810c5a753e7))
* **memory:** deriver survives impossible occurred_on dates + targeted re-derivation ([8941fa8](https://github.com/inite-ai/inite-brain-service/commit/8941fa873ed78c35d466a2b40848824895ff1dc6))
* **multi-hop:** malformed planner asOf degrades instead of 500ing the request ([e4fb0d7](https://github.com/inite-ai/inite-brain-service/commit/e4fb0d721c1f254b497f334edf0998b641248f3f))
* **multi-hop:** synthesize on single-hop plans (was returning empty answers) ([36d664f](https://github.com/inite-ai/inite-brain-service/commit/36d664fbd2568f6ef03f44d75d2e5e76f1b7a6e0))
* **privacy:** W1 — erasure reaches L0, user scope fences the raw substrate ([d05f8e3](https://github.com/inite-ai/inite-brain-service/commit/d05f8e391c2b9ae5c242f7cfb78f04beb6ff46ba))
* **registry:** kill the canonicalize snapshot storm (open-vocab O(n^2)) ([f9ccb18](https://github.com/inite-ai/inite-brain-service/commit/f9ccb1876af1d88f9d57ecc70b828198d8b3f50c))
* **scripts,common:** parity gate machine-readable verdict + real health version ([4b9b7b9](https://github.com/inite-ai/inite-brain-service/commit/4b9b7b9abc98b2e85cf78f36d3731eab567dcc33))
* **search,ingest,dreams:** vector::distance::knn() idiom for the three legacy KNN legs (V11 A4) ([d914f00](https://github.com/inite-ai/inite-brain-service/commit/d914f00a41247e24e6808d80f136b410cbcdc13a))
* **search:** edge-read policy fence + graph config-catalog truth (graph research 2026-08, action 1) ([c6b4917](https://github.com/inite-ai/inite-brain-service/commit/c6b49171e575bd344c9866890091b0bfcfe93467))
* **search:** fused honours segmentTopK; abort checkpoints in synthesize lanes ([5334f62](https://github.com/inite-ai/inite-brain-service/commit/5334f62ca260e0d22970699efcfc5bdc27886c68))
* **search:** fused honours segmentTopK; abort checkpoints in synthesize lanes ([33e6b42](https://github.com/inite-ai/inite-brain-service/commit/33e6b4206126c0486abc9866c926c3af46588713))
* **search:** make verbatimEvidence=routed reachable and make it fire on the SSA genre ([#257](https://github.com/inite-ai/inite-brain-service/issues/257)) ([0021897](https://github.com/inite-ai/inite-brain-service/commit/00218975c98d945e1bbc4b53863bfcf811564a97))
* **search:** routed dispatch keys on verbatim shape, not timeline shape ([070d37d](https://github.com/inite-ai/inite-brain-service/commit/070d37dde14a4a3925217673c690942729dbf554))
* **search:** W4 — fact-centric layers over the ranking, local reranker on by default ([918df75](https://github.com/inite-ai/inite-brain-service/commit/918df7577ed2575460d805db69e83121ba865ef4))
* **synthesize,admin:** normalize datetime columns to ISO before day-slicing ([54bd759](https://github.com/inite-ai/inite-brain-service/commit/54bd7590337eed797de4dedebdd4e9adac3ede3c))
* **synthesize:** KNN legs project vector::distance::knn(), not a fresh cosine + EXPLAIN guard ([a5346d5](https://github.com/inite-ai/inite-brain-service/commit/a5346d5ce35bb11d80138cac00fb795522f06cea))
* **synthesize:** minicheck verdict falls through the shared finalize gate + line-budget repair ([8614b8c](https://github.com/inite-ai/inite-brain-service/commit/8614b8c88b9b4369e2d14069e7ba1ef6c7f8f5de))
* **synthesize:** ordering frame v2 — specificity survives the list shape ([8efa80d](https://github.com/inite-ai/inite-brain-service/commit/8efa80dfd9ec3f0c6c312121c5d9cd433f36de99))
* **synthesize:** ordering record — strip exact-N scaffold, segment-level mentions (V10 §3 R1) ([e1ef931](https://github.com/inite-ai/inite-brain-service/commit/e1ef931a8120aa71203a26335c7ff2a3ac6ab856))
* **synthesize:** router surgery from the BEAM A/B — between-events and update-negations ([3676f13](https://github.com/inite-ai/inite-brain-service/commit/3676f1390ae571654ef86344f1fcc098577d4698))
* **synthesize:** row-policy seam on fact lanes + one user-scope pin per request ([981709b](https://github.com/inite-ai/inite-brain-service/commit/981709b1dc1e10fff2f305ef325a565ca1c5a142))
* **synthesize:** surface fact validity window so temporal questions answer ([6822531](https://github.com/inite-ai/inite-brain-service/commit/6822531288f19d291f6fa27c67a436bf1a169ae9))
* **synthesize:** W5 — verification and citations cover the whole prompt ([47e4dc3](https://github.com/inite-ai/inite-brain-service/commit/47e4dc35deffb37d24eab7cae8c398622a4ead83))
* **synthesize:** zero-score BM25 matches count as lexical mentions + scan parity e2e ([65ebddc](https://github.com/inite-ai/inite-brain-service/commit/65ebddc45daf18987dac585a32a7f0d3fb7c32aa))
* **versions:** W2 — the projection registry is the read pin, per tenant ([c7e6cdb](https://github.com/inite-ai/inite-brain-service/commit/c7e6cdb4f148016e1bff010e874ae71c63532f67))


### Performance Improvements

* **admin:** batch multi-row INSERTs in deriver and segment composer ([6ee70e2](https://github.com/inite-ai/inite-brain-service/commit/6ee70e28322cd45d1a8fa027b5b3e5124fe91d27))
* **ingest:** batch mention edge RELATE into two round-trips (INGEST_BATCH_EDGES) ([ea3c5f2](https://github.com/inite-ai/inite-brain-service/commit/ea3c5f26845e8d9f56d27d1da84da8017ec94070))
* **ingest:** HNSW approximate KNN for inline entity-resolution name scan ([5dbbfe2](https://github.com/inite-ai/inite-brain-service/commit/5dbbfe2964ab15a251b56f69841a2d325146de0f))
* **search:** release the scoped connection before rerank LLM awaits ([f9195eb](https://github.com/inite-ai/inite-brain-service/commit/f9195eb6a6bcb301891a2d500daaa0c13b545527))
* **synthesize:** parallelize lane collection ([0f9b868](https://github.com/inite-ai/inite-brain-service/commit/0f9b868c081fced0be524053da07e4cc38aa7453))


### Reverts

* **agent-qa:** restore prior answer prompt — the rewrite regressed LoCoMo ([0cc6162](https://github.com/inite-ai/inite-brain-service/commit/0cc61622a458648cac53cd7de8a05d202326c766))


### Code Refactoring

* **engine:** S1 — delete measurement-killed forks, code paths included ([1c2e295](https://github.com/inite-ai/inite-brain-service/commit/1c2e2955ae06c38fc47ca66094b921100e2b503d))
* **engine:** S2 — fold the default-on winners into the single path ([13efb1e](https://github.com/inite-ai/inite-brain-service/commit/13efb1ea8b7fa3f9ec57e29b7c3f1df580529280))
* **engine:** S3 — RetrievalProfile object + first-class Lane registry ([95d3300](https://github.com/inite-ai/inite-brain-service/commit/95d330071d357d89d2ae36921097fd745acd31dd))
* **extraction:** S4 — one extraction pipeline profile + one write primitive ([4431605](https://github.com/inite-ai/inite-brain-service/commit/4431605eb02dbac3735614c86c3048a2a9a3ac49))

## [0.8.1](https://github.com/inite-ai/inite-brain-service/compare/v0.8.0...v0.8.1) (2026-07-17)


### Bug Fixes

* **docs:** rename reserved mermaid node id 'graph' — README diagram failed to render ([#220](https://github.com/inite-ai/inite-brain-service/issues/220)) ([fa991ff](https://github.com/inite-ai/inite-brain-service/commit/fa991ff50a1047abfd948a1d03c1070fce2ab9ff))
* **security:** CodeQL-recognizable shapes — fromEntries summaries, typeof template guard ([#219](https://github.com/inite-ai/inite-brain-service/issues/219)) ([7a51da0](https://github.com/inite-ai/inite-brain-service/commit/7a51da0d48c167ff18066ceafe3566d4c4c9815d))

## [0.8.0](https://github.com/inite-ai/inite-brain-service/compare/v0.7.0...v0.8.0) (2026-07-17)


### Features

* **admin-ui:** packs, marketplace curation, and sources reputation panels ([#210](https://github.com/inite-ai/inite-brain-service/issues/210)) ([3bac9c4](https://github.com/inite-ai/inite-brain-service/commit/3bac9c461f86f8ffcf8717a9c105db125eb6c734))
* **admin-ui:** static registry API key path for marketplace writes ([#211](https://github.com/inite-ai/inite-brain-service/issues/211)) ([415928f](https://github.com/inite-ai/inite-brain-service/commit/415928f9af98d77e17be4b0f269d988c0b9a92b0))
* **auth:** inite-auth vertical tightening — per-user memory, agent grants, ABAC delivery ([#214](https://github.com/inite-ai/inite-brain-service/issues/214)) ([b4e95c8](https://github.com/inite-ai/inite-brain-service/commit/b4e95c8eb7db249b96607e4a72ef3e659c7c0cfd))
* **deploy:** enable marketplace billing and MCP pack query tools in prod ([#215](https://github.com/inite-ai/inite-brain-service/issues/215)) ([bccaa72](https://github.com/inite-ai/inite-brain-service/commit/bccaa7224e146250c600883fc32c4d51f07118cf))
* **mcp:** pack-declared MCP tools — query tools over pack predicates + HMAC-proxied external tools ([#204](https://github.com/inite-ai/inite-brain-service/issues/204)) ([24c697a](https://github.com/inite-ai/inite-brain-service/commit/24c697a3c401c47f259a7788d606db063017ad41))
* **packs:** seed documents — packs ship knowledge through the document pipeline ([#200](https://github.com/inite-ai/inite-brain-service/issues/200)) ([8e51dba](https://github.com/inite-ai/inite-brain-service/commit/8e51dbaa3ae96c9aa3a54270dfcef028a5cf3ef3))
* **registry:** marketplace — featured curation, publisher profiles, paid packs via billing service ([#202](https://github.com/inite-ai/inite-brain-service/issues/202)) ([aee950f](https://github.com/inite-ai/inite-brain-service/commit/aee950f9d411aff0f02a01f4994db346b338b38d))
* **sources:** read-only trust-inputs API under brain:read ([#199](https://github.com/inite-ai/inite-brain-service/issues/199)) ([3fc702d](https://github.com/inite-ai/inite-brain-service/commit/3fc702d2b3dec4782c2727ee7639e75d93c5f434))


### Bug Fixes

* **admin-ui:** config/jobs panel drift + in-repo drift guards ([#207](https://github.com/inite-ai/inite-brain-service/issues/207)) ([f6755dc](https://github.com/inite-ai/inite-brain-service/commit/f6755dc5bcb24231974e06ebc5c4a98b057998bc))
* **auth:** allow registry:curate on introspected operator keys ([#216](https://github.com/inite-ai/inite-brain-service/issues/216)) ([fe39a82](https://github.com/inite-ai/inite-brain-service/commit/fe39a8295cc50d2c2c1fbb20d88092ae3a534dbc))
* **db:** tolerate concurrent migration appliers racing the ledger insert ([#203](https://github.com/inite-ai/inite-brain-service/issues/203)) ([589c1e5](https://github.com/inite-ai/inite-brain-service/commit/589c1e5ca422833053f528a87baa5b0e76b509ab))
* **entities,app:** real transaction-time axis for profile/timeline + timeline event rendering ([#208](https://github.com/inite-ai/inite-brain-service/issues/208)) ([67935a8](https://github.com/inite-ai/inite-brain-service/commit/67935a8a9d12dbdb3b898c032aef0a0fa3da4db7))
* **release:** bump docs/openapi.json info.version in release PRs ([#217](https://github.com/inite-ai/inite-brain-service/issues/217)) ([d48b734](https://github.com/inite-ai/inite-brain-service/commit/d48b734fcd8fb217244fb5ef9737375fda7c1f3f))
* **security:** CodeQL backlog — linear email check, Map template dispatch, null-proto summaries; tolerant AI summary ([#218](https://github.com/inite-ai/inite-brain-service/issues/218)) ([4786648](https://github.com/inite-ai/inite-brain-service/commit/4786648e7d39042105e34e66db752dc58451b910))

## [0.7.0](https://github.com/inite-ai/inite-brain-service/compare/v0.6.2...v0.7.0) (2026-07-16)


### Features

* **api:** generated OpenAPI 3.1 spec for the platform surface ([#195](https://github.com/inite-ai/inite-brain-service/issues/195)) ([9b22f66](https://github.com/inite-ai/inite-brain-service/commit/9b22f6662087c17b60d0661f05adc062a6c0ce70))
* **auth:** per-pack binding for indexer:write keys ([#192](https://github.com/inite-ai/inite-brain-service/issues/192)) ([13576d1](https://github.com/inite-ai/inite-brain-service/commit/13576d1a82a61a65ecd49d7daf5bcc3bbd7e86e8))
* **documents:** signed webhook push hints for external indexers ([#193](https://github.com/inite-ai/inite-brain-service/issues/193)) ([2b01184](https://github.com/inite-ai/inite-brain-service/commit/2b01184ce87280f5084bf9688ebdb64f22d81328))
* **documents:** work-discovery pull API for external indexers ([#181](https://github.com/inite-ai/inite-brain-service/issues/181)) ([23ad966](https://github.com/inite-ai/inite-brain-service/commit/23ad966867063cedbdde2ac09d5e8186da02fda6))
* **observability:** self-hosted monitoring stack (VictoriaMetrics + Loki + Tempo + Alloy + Grafana) ([#165](https://github.com/inite-ai/inite-brain-service/issues/165)) ([75d0952](https://github.com/inite-ai/inite-brain-service/commit/75d095263626656b54939d3c63d9af7574930a5b))
* **ops:** PROCESS_ROLE api|worker|all split with compose recipe ([#190](https://github.com/inite-ai/inite-brain-service/issues/190)) ([0bf8bf9](https://github.com/inite-ai/inite-brain-service/commit/0bf8bf943ae555f1674202ff9d34bd74101344d3))
* **packs:** pack:init scaffold + authoring quickstart docs ([#185](https://github.com/inite-ai/inite-brain-service/issues/185)) ([b372573](https://github.com/inite-ai/inite-brain-service/commit/b372573e81b0d1cd59fb016e846d2bc83ed97368))
* **registry:** download counters and verified-publisher badge ([#186](https://github.com/inite-ai/inite-brain-service/issues/186)) ([a14d56d](https://github.com/inite-ai/inite-brain-service/commit/a14d56ddf87c6c4b6c64bb5dcf8793da50ac2c10))
* **registry:** pull-only cross-instance mirroring (REGISTRY_UPSTREAM_URL) ([#196](https://github.com/inite-ai/inite-brain-service/issues/196)) ([9123e64](https://github.com/inite-ai/inite-brain-service/commit/9123e64cfe1da5360ea9405c00b73ff587324f0c))


### Bug Fixes

* **db:** shape-aware transaction return slot — 2.x answers without BEGIN/COMMIT slots ([#175](https://github.com/inite-ai/inite-brain-service/issues/175)) ([9bfe05f](https://github.com/inite-ai/inite-brain-service/commit/9bfe05fdc26e86b800746e0e13353b004b1d16be))
* **deploy:** stop routing /metrics publicly + point OTLP at the monitoring collector ([#167](https://github.com/inite-ai/inite-brain-service/issues/167)) ([c6a865b](https://github.com/inite-ai/inite-brain-service/commit/c6a865bad8de88992d66a5843fb65c2e8a523d37))
* **jobs:** audit wave P1 — reaper lease guard, missing indexes, catalogue drift ([#176](https://github.com/inite-ai/inite-brain-service/issues/176)) ([c5d7c62](https://github.com/inite-ai/inite-brain-service/commit/c5d7c621f3139b1b5f6c1dd5a50b0e8e71d58104))
* **jobs:** point-read the lease record — end the leader_lease conflict storm ([#169](https://github.com/inite-ai/inite-brain-service/issues/169)) ([7610112](https://github.com/inite-ai/inite-brain-service/commit/7610112774c5a691489932b424d42f56ad0f46f7))
* **jobs:** single-arg type::record in lease SQL — 2-arg form is a cast on SurrealDB 2.x ([#170](https://github.com/inite-ai/inite-brain-service/issues/170)) ([bde4a29](https://github.com/inite-ai/inite-brain-service/commit/bde4a2906f040264fc1389840509cff293fdb17c))
* **jobs:** version-agnostic lease/claim deadlines — unblock background jobs in prod ([#166](https://github.com/inite-ai/inite-brain-service/issues/166)) ([ca45b36](https://github.com/inite-ai/inite-brain-service/commit/ca45b36bfdecf3c9216aa9280738c7e8b2aee58f))
* **search,mcp:** audit wave P2 — flag parser sweep, MCP hardening, unified closure, hot-path ([#177](https://github.com/inite-ai/inite-brain-service/issues/177)) ([bf14a38](https://github.com/inite-ai/inite-brain-service/commit/bf14a389fbbdf3a5750371bac91825a7374b32a0))
* **security:** resolve CodeQL findings, dependency alerts, and workflow hardening ([#198](https://github.com/inite-ai/inite-brain-service/issues/198)) ([01f5b49](https://github.com/inite-ai/inite-brain-service/commit/01f5b4914d6b5ea0c76bd29c122208ab8a7de225))


### Performance Improvements

* **admin:** move NLI intent classifier to a worker thread ([#182](https://github.com/inite-ai/inite-brain-service/issues/182)) ([e55296a](https://github.com/inite-ai/inite-brain-service/commit/e55296adfaceb8e250c84157f24d69b8c95a4643))
* **ai:** local NER pipeline to a worker thread ([#191](https://github.com/inite-ai/inite-brain-service/issues/191)) ([09e7856](https://github.com/inite-ai/inite-brain-service/commit/09e7856da18939a4321933707de976eab7be78f2))
* **communities:** offload label propagation to the job worker pool ([#184](https://github.com/inite-ai/inite-brain-service/issues/184)) ([ee4967c](https://github.com/inite-ai/inite-brain-service/commit/ee4967c48f43509a70f59fb86cedd1b72214a5dd))
* **dreams,documents:** audit wave P3 — flag-gated pipeline fixes ([#178](https://github.com/inite-ai/inite-brain-service/issues/178)) ([e868254](https://github.com/inite-ai/inite-brain-service/commit/e868254df718871cf33839acd1b7c06de6dc30f7))
* **jobs:** bounded per-jobType poller concurrency with tenant and global caps ([#183](https://github.com/inite-ai/inite-brain-service/issues/183)) ([fc97d01](https://github.com/inite-ai/inite-brain-service/commit/fc97d019851a821672dad2d8a08ac79495774d69))
* **live:** audit wave P4 — nightly refit batching, bounded reads, gauge fixes ([#179](https://github.com/inite-ai/inite-brain-service/issues/179)) ([7509116](https://github.com/inite-ai/inite-brain-service/commit/7509116bd0f80085474c2a4fcfe2288707c7187f))
* **search:** offload tokenBudget counting to the worker pool with sync fallback ([#189](https://github.com/inite-ai/inite-brain-service/issues/189)) ([ccc6c59](https://github.com/inite-ai/inite-brain-service/commit/ccc6c59be1fc0443b065641caabe590608fd0c1c))

## [0.6.2](https://github.com/inite-ai/inite-brain-service/compare/v0.6.1...v0.6.2) (2026-07-11)


### Bug Fixes

* **documents:** audit wave F3 — async run-ledger reliability + external provenance ([#162](https://github.com/inite-ai/inite-brain-service/issues/162)) ([fc54552](https://github.com/inite-ai/inite-brain-service/commit/fc54552a31bab856d76925596bc3cde1e711a4f6))
* **func:** audit wave F1 — dead leases page, limit&gt;20 cap, MCP pack parity, doc drift ([#160](https://github.com/inite-ai/inite-brain-service/issues/160)) ([140647b](https://github.com/inite-ai/inite-brain-service/commit/140647b17d3db694e887fefb2c35fdd13bad2f23))
* **ingest:** audit wave F2 — detect_contradiction mirrors fn::resolve_fact (0055) ([#161](https://github.com/inite-ai/inite-brain-service/issues/161)) ([0c5c844](https://github.com/inite-ai/inite-brain-service/commit/0c5c8442daf7415c29a4d5ecc55a7fa875a02ebc))
* **observability:** audit wave F4 — corroborate backlog, rerank metric, config catalogue, docs ([#163](https://github.com/inite-ai/inite-brain-service/issues/163)) ([38cbdb7](https://github.com/inite-ai/inite-brain-service/commit/38cbdb7689cb36bc1c0ef6b55f3896bb00a5519f))

## [0.6.1](https://github.com/inite-ai/inite-brain-service/compare/v0.6.0...v0.6.1) (2026-07-11)


### Bug Fixes

* **hnsw:** refuse create on a stale-dimension index + document drop-first recovery ([#158](https://github.com/inite-ai/inite-brain-service/issues/158)) ([efaa6ea](https://github.com/inite-ai/inite-brain-service/commit/efaa6ea82e2890bf0d41fd99a3608b78a03ce37c))
* **security:** audit wave A — dead nightly cron + phantom-fence PII leaks + artifact scope ([#154](https://github.com/inite-ai/inite-brain-service/issues/154)) ([c32c4c8](https://github.com/inite-ai/inite-brain-service/commit/c32c4c825408715c5b15068719811d8d78f1dce4))
* **security:** audit wave B — feedback trust farming, source.meta bypass, entity scope collision ([#156](https://github.com/inite-ai/inite-brain-service/issues/156)) ([18fd8eb](https://github.com/inite-ai/inite-brain-service/commit/18fd8eb141a019d3f987fd0924254601de059f49))
* **security:** audit wave C — ABAC behind-flag hardening (meta-union, resolver, windows, candidates) ([#157](https://github.com/inite-ai/inite-brain-service/issues/157)) ([7153a61](https://github.com/inite-ai/inite-brain-service/commit/7153a61f10440c7d0ac89ab9e1ac06ec676b7ff2))
* **gdpr:** audit wave E — env-flag coverage, ABAC fence validation, edge audit purge ([#159](https://github.com/inite-ai/inite-brain-service/issues/159)) ([0ecddcf](https://github.com/inite-ai/inite-brain-service/commit/0ecddcf))

## [0.6.0](https://github.com/inite-ai/inite-brain-service/compare/v0.5.0...v0.6.0) (2026-07-10)


### Features

* **abac-ui:** match previews, decision charts, live tail, graph lens (UI wave 2) ([#149](https://github.com/inite-ai/inite-brain-service/issues/149)) ([d561019](https://github.com/inite-ai/inite-brain-service/commit/d561019afaa5ec6f2c2da2d513d3b2818ec1a72f))
* **abac-ui:** policy editor + Key Lens + decisions feed (admin UI wave 1) ([#148](https://github.com/inite-ai/inite-brain-service/issues/148)) ([0659c7b](https://github.com/inite-ai/inite-brain-service/commit/0659c7b7eb216074fd2c0f3ce1b704d67a3a3821))
* **abac:** DB-fence groundwork + finding — SurrealDB PERMISSIONS inert for system users ([#151](https://github.com/inite-ai/inite-brain-service/issues/151)) ([69b7a95](https://github.com/inite-ai/inite-brain-service/commit/69b7a957b40545de33a3aa48cb22b3c070f09368))
* **abac:** metadata projection + simulation surface + tooling endpoints ([#152](https://github.com/inite-ai/inite-brain-service/issues/152)) ([fd1f71b](https://github.com/inite-ai/inite-brain-service/commit/fd1f71b58f73d607d42ac54daf2025b6a55c207a))
* **abac:** per-key policy sets — action gating + row-level read filtering ([#146](https://github.com/inite-ai/inite-brain-service/issues/146)) ([bae8ec4](https://github.com/inite-ai/inite-brain-service/commit/bae8ec460f38a6395d1001a7f82f85e45949a8cc))
* **abac:** temporal windows + meta backfill + corroboration meta-union ([#150](https://github.com/inite-ai/inite-brain-service/issues/150)) ([1400be0](https://github.com/inite-ai/inite-brain-service/commit/1400be0fc5e3290763720c7f2be5a13f3fff1ead))
* **memory:** quality waves 1–3 + per-user scope tier — hygiene fixes, usage/feedback loops, promotion, HNSW, user memory ([#145](https://github.com/inite-ai/inite-brain-service/issues/145)) ([86aa9c1](https://github.com/inite-ai/inite-brain-service/commit/86aa9c19656a9f5145384f6a76341df950588a90))
* **metrics:** feed the brain_policy_sets_active gauge from the nightly sweep ([#153](https://github.com/inite-ai/inite-brain-service/issues/153)) ([a814375](https://github.com/inite-ai/inite-brain-service/commit/a8143751af71f4408cf15422c6a7a4a2aede5a42))


### Bug Fixes

* source-reputation abuse, document-pipeline blockers, local reranker, cost caps ([#142](https://github.com/inite-ai/inite-brain-service/issues/142)) ([1bf6a62](https://github.com/inite-ai/inite-brain-service/commit/1bf6a62c53f4f664db530516246bc32d48f998ba))

## [0.5.0](https://github.com/inite-ai/inite-brain-service/compare/v0.4.0...v0.5.0) (2026-07-09)


### Features

* **documents:** Source → Indexer → Candidates → Brain document pipeline ([#140](https://github.com/inite-ai/inite-brain-service/issues/140)) ([4597261](https://github.com/inite-ai/inite-brain-service/commit/4597261e9263e69071a3b03d1c4ba8ce82aa4e12))

## [0.4.0](https://github.com/inite-ai/inite-brain-service/compare/v0.3.0...v0.4.0) (2026-07-09)


### Features

* **search:** local cross-encoder reranker fallback (no Cohere key) ([#6](https://github.com/inite-ai/inite-brain-service/issues/6)) ([#139](https://github.com/inite-ai/inite-brain-service/issues/139)) ([bc1bee8](https://github.com/inite-ai/inite-brain-service/commit/bc1bee8af1f83afa66ebcb0f34f38af49b711a2d))


### Bug Fixes

* **landing:** add x-default hreflang to the sitemap ([#135](https://github.com/inite-ai/inite-brain-service/issues/135)) ([d4c983e](https://github.com/inite-ai/inite-brain-service/commit/d4c983e0c62182860640bd80a08e88051a40e627))
* **landing:** full ESLint in CI, replacing removed `next lint` ([#3](https://github.com/inite-ai/inite-brain-service/issues/3)) ([#136](https://github.com/inite-ai/inite-brain-service/issues/136)) ([f656e45](https://github.com/inite-ai/inite-brain-service/commit/f656e45edecab6375f56fde1214097682c65d3b4))

## [0.3.0](https://github.com/inite-ai/inite-brain-service/compare/v0.2.0...v0.3.0) (2026-07-08)


### Features

* **code-memory:** external-corpus labeler + confidence gate for the decision gate (track C) ([#105](https://github.com/inite-ai/inite-brain-service/issues/105)) ([7b2e9fa](https://github.com/inite-ai/inite-brain-service/commit/7b2e9fa5340e92fc78c63c4fae252ed61b4f805b))
* **code-memory:** multi-label kinds heads + frozen golden eval for the gate (track C) ([#110](https://github.com/inite-ai/inite-brain-service/issues/110)) ([b12233f](https://github.com/inite-ai/inite-brain-service/commit/b12233fecbc3eec328301d05299964761946fd8d))
* **code-memory:** Phase 0 — record_decision/why MCP tools + code-decision predicate pack ([#71](https://github.com/inite-ai/inite-brain-service/issues/71)) ([ee903f4](https://github.com/inite-ai/inite-brain-service/commit/ee903f47216dee67d89ce31f267850409c67fca9))
* **code-memory:** Phase 1 — hybrid client-side decision capture (layered gate + LLM extract) ([#72](https://github.com/inite-ai/inite-brain-service/issues/72)) ([75a1ac0](https://github.com/inite-ai/inite-brain-service/commit/75a1ac097f73e5e97faa842240819ed32ba64b83))
* **code-memory:** Phase 2 — drift-resistant symbol anchors (SCIP-style) + grounding + validation ([#86](https://github.com/inite-ai/inite-brain-service/issues/86)) ([4509ebc](https://github.com/inite-ai/inite-brain-service/commit/4509ebc239539470dc8b36d7c495a2f78de64f8a))
* **code-memory:** Phase 2b — anchor re-validation sweep (list/reanchor/invalidate) ([#89](https://github.com/inite-ai/inite-brain-service/issues/89)) ([0ed5bcf](https://github.com/inite-ai/inite-brain-service/commit/0ed5bcf14a53382859c52efe80cb6a236cc21164))
* **code-memory:** Phase 3 — eval gate (recall + invariant surfacing) + metrics + golden ([#87](https://github.com/inite-ai/inite-brain-service/issues/87)) ([386bc27](https://github.com/inite-ai/inite-brain-service/commit/386bc272f07e98c6d3dcb920773a08aa1a4168a5))
* **code-memory:** Phase 3b — semantic recall leg + recall_decisions MCP tool ([#88](https://github.com/inite-ai/inite-brain-service/issues/88)) ([0a7423d](https://github.com/inite-ai/inite-brain-service/commit/0a7423d4a26bda5067f766b8cf234b8816821a9d))
* **code-memory:** ship a default gate model + hybrid gate as the default (track C) ([#111](https://github.com/inite-ai/inite-brain-service/issues/111)) ([3a179f3](https://github.com/inite-ai/inite-brain-service/commit/3a179f3510a1f6dc5860ac9e541c10bf046bc8bd))
* **code-memory:** silver-dataset harness for the trained Layer-1 gate (track C) ([#101](https://github.com/inite-ai/inite-brain-service/issues/101)) ([5b3ddb3](https://github.com/inite-ai/inite-brain-service/commit/5b3ddb34c93ccc4f80657cadab5649cd8c232370))
* **code-memory:** teacher verification (LLM-judge) — a stronger teacher for track C ([#107](https://github.com/inite-ai/inite-brain-service/issues/107)) ([0418868](https://github.com/inite-ai/inite-brain-service/commit/0418868fdea68c06e445c66b2f196eb9e963755a))
* **code-memory:** trained Layer-1 decision gate — student model, train + serve (track C) ([#103](https://github.com/inite-ai/inite-brain-service/issues/103)) ([0b2ee11](https://github.com/inite-ai/inite-brain-service/commit/0b2ee11f5a0656fdcb73adcc30034be93de0a276))
* **domain-packs:** consume evalFixtures — run a pack's eval cases against the live extractor ([#108](https://github.com/inite-ai/inite-brain-service/issues/108)) ([9b6cb71](https://github.com/inite-ai/inite-brain-service/commit/9b6cb71a62569c1b3761f1ca7cda2c0dbf19c7d7))
* **domain-packs:** consume extractionProfile via real_estate — the second pack ([#93](https://github.com/inite-ai/inite-brain-service/issues/93)) ([7f3d128](https://github.com/inite-ai/inite-brain-service/commit/7f3d128c797d9eb48c92cf4303067df001462df3))
* **domain-packs:** distribution — JSON-manifest install CLI + content-integrity checksum ([#90](https://github.com/inite-ai/inite-brain-service/issues/90)) ([edbec28](https://github.com/inite-ai/inite-brain-service/commit/edbec28fc3ba25ca10522b052bdc2df3d3fd7413))
* **domain-packs:** industry pack library — fintech, medical, legal ([#112](https://github.com/inite-ai/inite-brain-service/issues/112)) ([ae8f6ff](https://github.com/inite-ai/inite-brain-service/commit/ae8f6fffbc3ac71e4acdf3839b85f997c0e9849c))
* **domain-packs:** more industry packs — insurance, hr ([#114](https://github.com/inite-ai/inite-brain-service/issues/114)) ([1bee640](https://github.com/inite-ai/inite-brain-service/commit/1bee64063a83951bbdc24c69b748bc1061190b8d))
* **domain-packs:** pluggable versioned ontology pack standard + namespacing (code-memory becomes pack [#1](https://github.com/inite-ai/inite-brain-service/issues/1)) ([#73](https://github.com/inite-ai/inite-brain-service/issues/73)) ([d035661](https://github.com/inite-ai/inite-brain-service/commit/d035661f32594d40993118f3c5a90651e2620f01))
* **domain-packs:** publisher signatures — ed25519 sign/verify + install trust policy ([#91](https://github.com/inite-ai/inite-brain-service/issues/91)) ([891fd40](https://github.com/inite-ai/inite-brain-service/commit/891fd40e2fcf4eeed69e75b7a3587ccd8285aa59))
* **domain-packs:** runtime per-tenant pack install/uninstall (admin API + migration) ([#85](https://github.com/inite-ai/inite-brain-service/issues/85)) ([27ad717](https://github.com/inite-ai/inite-brain-service/commit/27ad717a4bc6b307c61ce80c49e291b814953f61))
* **ops:** observability + deploy resilience ([#30](https://github.com/inite-ai/inite-brain-service/issues/30)) ([8b04244](https://github.com/inite-ai/inite-brain-service/commit/8b04244b65c7aa8b4e1a65b359fa8bfc7575bde1))
* **registry:** CLIs, first-party seed, and docs for the pack registry ([#97](https://github.com/inite-ai/inite-brain-service/issues/97)) ([3c25b50](https://github.com/inite-ai/inite-brain-service/commit/3c25b50e02c5357ca086a87e62bc9c9b63557548))
* **registry:** global Domain Pack registry — publish, discover, install-from-registry ([#96](https://github.com/inite-ai/inite-brain-service/issues/96)) ([9807870](https://github.com/inite-ai/inite-brain-service/commit/9807870217c50229ecb390b426fd0416d4a7ce2a))
* **registry:** public server-rendered registry UI (GET /registry/ui) ([#115](https://github.com/inite-ai/inite-brain-service/issues/115)) ([a07ddc4](https://github.com/inite-ai/inite-brain-service/commit/a07ddc4bb93c8fa0bd227e164712e165432e6ace))
* **security:** auth hardening, body limits, worker-pool self-heal & correctness fences ([#27](https://github.com/inite-ai/inite-brain-service/issues/27)) ([a89c625](https://github.com/inite-ai/inite-brain-service/commit/a89c625d96181574f31fed7771a6d564baebd475))
* **trust:** cross-source corroboration — agreement strengthens instead of dueling (source-reputation phase 4) ([#121](https://github.com/inite-ai/inite-brain-service/issues/121)) ([dd6543e](https://github.com/inite-ai/inite-brain-service/commit/dd6543ed38353fad6e4e5469186db97869620e11))
* **trust:** domain-scoped source reputation + history trail (source-reputation phase 2) ([#119](https://github.com/inite-ai/inite-brain-service/issues/119)) ([2e4fd9c](https://github.com/inite-ai/inite-brain-service/commit/2e4fd9c17fe936ce0916f2e6afd0a50f2e702c19))
* **trust:** fact_trust at read time — trust moves rankings, with a stored "because" (source-reputation phase 5) ([#122](https://github.com/inite-ai/inite-brain-service/issues/122)) ([cfe51e2](https://github.com/inite-ai/inite-brain-service/commit/cfe51e2d5979b9e7bea1b9aed7fd4bd775aa3b48))
* **trust:** persist trust snapshot + conflict trace on facts, evidence[] in source (source-reputation phase 1) ([#118](https://github.com/inite-ai/inite-brain-service/issues/118)) ([51d23b0](https://github.com/inite-ai/inite-brain-service/commit/51d23b0cc2295d4b8e2baf797a40f82be5a9a171))
* **trust:** source registry + authority activation + reputation read APIs (source-reputation phase 3) ([#120](https://github.com/inite-ai/inite-brain-service/issues/120)) ([ca06ff6](https://github.com/inite-ai/inite-brain-service/commit/ca06ff6f505d6059c8ffaaf041781eee1ebe8570))


### Bug Fixes

* **audit:** wave-1 hotfixes — MCP scope gates, backdated supersede, eval watchdog, cache poisoning ([#117](https://github.com/inite-ai/inite-brain-service/issues/117)) ([85587bb](https://github.com/inite-ai/inite-brain-service/commit/85587bba8238ef6b58b0a9137363f9d0aa9bce40))
* **code-memory:** sweep blast-radius guard, resolver ext-gate, reanchor threshold, gate ratchet, sink timeout (audit wave 4) ([#128](https://github.com/inite-ai/inite-brain-service/issues/128)) ([58138d6](https://github.com/inite-ai/inite-brain-service/commit/58138d687d5b6546a786adbf6f353d4f0f2ce4be))
* **communities:** deterministic fact order so community summaries are reproducible ([#32](https://github.com/inite-ai/inite-brain-service/issues/32)) ([48c4f7b](https://github.com/inite-ai/inite-brain-service/commit/48c4f7b9421dd68d56eafa3a4cae9ce627f6cf3b))
* **domain-packs:** apply pack-upgrade diff + fold profiles into versionHash (audit wave 2) ([#125](https://github.com/inite-ai/inite-brain-service/issues/125)) ([36f602a](https://github.com/inite-ai/inite-brain-service/commit/36f602a4bc9a0360fdc1e154cade0df6b155859b))
* **domain-packs:** cap pack-eval fixtures + throttle the eval route (audit H7) ([#127](https://github.com/inite-ai/inite-brain-service/issues/127)) ([c2070c2](https://github.com/inite-ai/inite-brain-service/commit/c2070c23610b82ba9ae5465146f3a77c66144a54))
* **domain-packs:** reinstall reactivation + validate enums + reject downgrade (audit wave 2) ([#124](https://github.com/inite-ai/inite-brain-service/issues/124)) ([33b2b16](https://github.com/inite-ai/inite-brain-service/commit/33b2b168bbaacd06abb837db6eb3e1c0ecdb1f0e))
* **eval:** CI-aware delta-gate — widen tolerance by the baseline's own bootstrap band ([#123](https://github.com/inite-ai/inite-brain-service/issues/123)) ([d543ca1](https://github.com/inite-ai/inite-brain-service/commit/d543ca1a86f402b8a208dc77f9e7a6092231260b))
* **jobs:** make JobDispatcherService.dispatchBody take an options object (max-params) ([#66](https://github.com/inite-ai/inite-brain-service/issues/66)) ([a1211e8](https://github.com/inite-ai/inite-brain-service/commit/a1211e8187baec5efca8313dd5b577b736d527a0))
* **ops/ci/docs:** shutdown ordering, snapshot herd dedup, strict lint:ci, docker-smoke 3.1.5, dead script, MCP doc counts (audit wave 5) ([#129](https://github.com/inite-ai/inite-brain-service/issues/129)) ([4ac528b](https://github.com/inite-ai/inite-brain-service/commit/4ac528bfa96e50f13d5b56040f7af339f9cf328b))
* **registry:** publish-race retry, builtin squatting, projection, pagination, esc coerce (audit wave 3) ([#126](https://github.com/inite-ai/inite-brain-service/issues/126)) ([9d5cce2](https://github.com/inite-ai/inite-brain-service/commit/9d5cce2c3158cf339ea468ee6f460e7c7fd732c4))
* **synthesize:** resolve inline + prefix-drifted citations (citation-rate) ([#42](https://github.com/inite-ai/inite-brain-service/issues/42)) ([196a9b1](https://github.com/inite-ai/inite-brain-service/commit/196a9b176db54c2e2817d811b01b92081fca6d2f))
* **test:** migrate runner-driven specs off the SDK to HttpBrainClient ([#45](https://github.com/inite-ai/inite-brain-service/issues/45)) ([a4564bd](https://github.com/inite-ai/inite-brain-service/commit/a4564bdbab564406e0911e528bf24f3e06d18a38))

## [0.2.0](https://github.com/inite-ai/inite-brain-service/compare/v0.1.0...v0.2.0) (2026-06-25)


### Features

* **app:** end-user memory UI with Explore/Develop console ([#26](https://github.com/inite-ai/inite-brain-service/issues/26)) ([fb5b27e](https://github.com/inite-ai/inite-brain-service/commit/fb5b27e0250aaf71d09e8fa5a430bf10e0349d97))
* **db:** move identity-merge, zombie-reap & locale tagging into SurrealDB functions ([#23](https://github.com/inite-ai/inite-brain-service/issues/23)) ([680e814](https://github.com/inite-ai/inite-brain-service/commit/680e814f468f16b3fa6b45cd7e9d7a0eb980a4f7))
* **ingest:** inline entity resolution at write time ([#21](https://github.com/inite-ai/inite-brain-service/issues/21)) ([9758ec8](https://github.com/inite-ai/inite-brain-service/commit/9758ec8c56fdf7bbd7017a027e29a6a4d96a0ed6))
* topic communities + watermark summarisation ([#20](https://github.com/inite-ai/inite-brain-service/issues/20)) ([704eb08](https://github.com/inite-ai/inite-brain-service/commit/704eb08c271183c43e19d8dd95d85b9a74f69656))


### Bug Fixes

* **brain-mcp:** explicit types:[node] so it builds under TypeScript 6 ([b247d1f](https://github.com/inite-ai/inite-brain-service/commit/b247d1f52f1b06b620075e3ff74c04eace6ca3a3))
* **db:** SurrealDB 3.x runtime gaps surfaced by full-Docker boot ([#25](https://github.com/inite-ai/inite-brain-service/issues/25)) ([3fb39a3](https://github.com/inite-ai/inite-brain-service/commit/3fb39a3d6a1a7c44bf4f3d92891b0fe281635a20))

## [Unreleased]

### Added

- **Topic communities** — the entity graph is now clustered into topic
  communities (label propagation over `knowledge_edge`, borrowed from
  graphiti). Each community carries a rolled-up summary + embedding and is
  exposed as a coarse retrieval scope via the MCP tools `search_communities`,
  `list_communities`, and `find_entity_communities`. Built off-hours by the
  dreams loop (`communities` op, gated by `DREAMS_COMMUNITIES_ENABLED`).
- **Watermark summarisation cache** — `summarize_entity` now invalidates its
  cache by a dual wall-clock / event-time watermark (graphiti `summarize_saga`
  pattern). A backfilled fact (newer `recordedAt`, past `validFrom`) correctly
  busts the cache, and results carry `asOfValid` — the event-time the summary
  reflects. Community summaries reuse the same watermark to skip rebuilding
  unchanged clusters.
- **Inline entity resolution at ingest** (opt-in, graphiti-style) — on the
  free-text mention path, before minting a new entity for an extracted name
  that missed the exact-name match, brain now cosine-searches existing
  entities and lets an LLM judge confirm same-as using the incoming mention's
  freshly-extracted facts. A confirmed match reuses the existing entity, so
  the near-duplicate is never created (narrows the dedup window that
  previously waited for the off-hours dreams pass). The judge prefers
  "different" when unsure — wrongly fusing two distinct entities (e.g. two
  "John Smith"s) is worse than a transient duplicate dreams can still merge.
  Gated by `INGEST_INLINE_RESOLUTION_ENABLED` (default off); any error or
  timeout falls back to create-new and never blocks ingest. Structured
  `POST /v1/ingest/fact` with an explicit `vertical:id` is untouched.

## [0.1.0] — 2026-06-23

First public open-source release.

### Added

- **Bitemporal knowledge graph** — every fact carries valid time and
  transaction time; query `now` or replay any past state via `asOf`.
- **Hybrid retrieval pipeline** — vector + BM25 fusion, HyPE, predicate
  router, graph edge-expansion, tier-aware PPR, cross-encoder, and a listwise
  LLM reranker with self-consistency. Each stage is a per-tenant feature flag.
- **Conflict-aware ingest** — scored resolution ladder with
  `INSERTED` / `COMPETING` / `SUPERSEDED` / `REJECTED` outcomes and a
  dead-letter table.
- **Memory lifecycle** — retract (auditable) and a synchronous GDPR forget
  cascade that leaves only an HMAC tombstone.
- **Identity resolution** — cross-vertical entity merge via `identity_of`.
- **Native MCP** — per-tenant Streamable HTTP endpoint with six scope-aware
  tools, plus four Anthropic-format agent skills.
- **Eval-gated CI** — multi-vertical retrieval + memory-lifecycle suite with
  bootstrap CIs; regressions past tolerance block merges.
- **Website** — marketing landing, bilingual (EN/RU) docs and blog, dynamic
  OG images, full SEO/AEO surface (robots, sitemap, llms.txt, ai.txt,
  agent-actions, JSON-LD) at [brain.inite.ai](https://brain.inite.ai).

### License

- AGPL-3.0-or-later.

[0.1.0]: https://github.com/inite-ai/inite-brain-service/releases/tag/v0.1.0
