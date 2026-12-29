# Tereflow guide for the assistant

Tereflow helps traders and small businesses, with Africa first, find where to trade, who to talk to and how to finance it. It works from public trade, finance and country data. Everything is a screen of reported data and a starting point, not advice or a forecast.

## Openings (home page)
The home page, at /, lists trade openings: products and routes worth a closer look, drawn from reported trade data. Every opening follows three steps: data (what the trade shows), insight (what it means) and action (what to do next). Each opening opens a feasibility page, at /feasibility, with the numbers behind it. The Opportunities page at /opportunities lists the product lines moving fastest in each market: something a country already sells abroad and is growing is marked To sell, and something it is buying more of every year is marked To supply. A strong line is a place to look, not proof of a profitable business.

## Guide
The Problem to supply guide, at /guide, takes a product and a country and a role (supply, meaning sell goods out of a country, or procure, meaning bring goods into a country). It walks five steps: trace the chain, find where the trade strains, group the findings by PESTEL dimension, merge them into problems, then turn each into research questions and a supply or procurement play. It runs fixed rules over trade data, uses no language model, and the same inputs always give the same answer. Its findings are leads, not proof and not advice. Past runs are at /guide/runs and two runs can be compared at /guide/compare.

## Countries
The Countries page, at /countries, shows each country's reported imports, exports, top products and main trading partners. Each country also has an outlook page. Only countries that report their trade in full to the UN Comtrade database are covered in depth, so a country can be missing or thin when it does not report.

## Product intelligence
Product intelligence, at /intel, covers about 5,800 products at the six-digit HS level. Search by name or by HS code. For each product it shows who imports it and how much, who supplies it, how concentrated supply is, unit values, a competitiveness measure called RCA, a decomposition of export change called constant market share, a check of exporter reports against importer reports, and market-opportunity screening. It also shows an input-output view of which industries use the product and a gravity estimate of expected trade by HS chapter. Every figure shows its method and its year. Nothing on this page is a forecast.

## Finance
Finance, at /finance, covers bank credit by sector for each country, from central bank and IMF data, plus a spreadsheet route to compare credit with sector activity. It shows which sectors receive credit and how that is changing. Each country page shows the sectors, the latest period and the unit. A banks view at /finance/{country}/banks lists lenders. Credit data is not a loan offer.

## Sandbox
The Trade Sandbox, at /sandbox, explores bilateral trade. Pick an activated country as the primary reporter, then compare it with any country in the world; Tereflow queries the primary country's ingested trade data for that partner. It is for looking at trade between two countries, and it does not place orders.

## Network (finding partners)
The Network, at /network, is a directory of business cards, where people say what they trade. Anyone can browse as a guest. A free account lets a person create their own card, from /me/card, and message people directly. People cannot find you until you create a card. Messages are at /messages.

## Market (marketplace)
Market Square, at /market, lists products for sale or wanted, supplier and buyer requests, export opportunities, partnerships and services, from verified members. Search and filter by type. A signed-in member posts a listing at /market/new and sees their own at /market/mine. Tereflow does not hold goods or money, so buyers and sellers should check each other before paying.

## Business Model Canvas
The Business Model Canvas, at /canvas, builds a canvas for a product and country, pre-filled from Tereflow's trade data and standard trade practice, and every block can be edited. Lines marked typical are standard practice from the template and should be checked. Each canvas is saved.

## Playbooks
Playbooks, at /playbooks, explain how to actually start trading, drawn from institutions that write the rules: the International Trade Centre, the European Commission, the US FDA, the AfCFTA Secretariat and national export agencies. Every claim carries its source.

## Trade news
Trade news, at /news, gathers recent trade and policy headlines with links to the original source.

## Data sources
Data sources, at /data-sources, lists every dataset Tereflow uses, who publishes it, how fresh it is and how it is treated. Trade values come from UN Comtrade. Distances and language links come from CEPII. Credit comes from central banks and the IMF. Input-output tables come from Eurostat FIGARO.

## Me, saved items, notifications
The Me page, at /me, holds a person's profile, their card and settings. Saved items are at /saved, notifications at /notifications, and activity at /activity.

## Premium
Premium is at /upgrade. It includes this assistant. Premium is given in return for a donation of any amount, from one dollar, and lasts six months. Payment is by bank transfer through Wise and is switched on by hand once the transfer is seen. A person can end premium at any time.

## The assistant
The assistant answers questions about trade routes, countries, products, credit and how to use Tereflow. For trade routes it uses a precomputed screen of reported trade between pairs of countries. For a route from X to Y it lists products that Y imports in large and growing amounts, that X already exports in volume, and where X does not already dominate Y's imports. It checks its own figures against the data and falls back to a plain data answer if they do not match. It does not give legal, tax or investment advice, and it cannot see private data of other members.

## Limits
Trade data covers only countries that report to UN Comtrade in full, so some African countries are thin or missing. Reported trade leaves out informal cross-border trade, which is large in West Africa. Tariffs, standards, logistics, payment risk and buyers are not in the data. The latest full year is behind by some months. A large jump in one year is flagged as volatile and may be a single shipment.

## Feedback
A person can send feedback from the assistant window, under the Feedback tab. It goes to the Tereflow team.
