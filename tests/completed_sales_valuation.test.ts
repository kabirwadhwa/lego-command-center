import { PriceType } from "@prisma/client";
import { isValuationEligibleEvidence } from "@/services/pricing/evidenceEligibility";
import { PriceEngineService } from "@/services/pricing/priceEngineService";
import { ProductIdentificationService } from "@/services/catalog/productIdentificationService";

describe("Completed Sales Valuation & Catawiki Truthfulness Rules", () => {
  describe("1. Identification of Architecture Sets 21006 and 21036", () => {
    test("Identifies 21006 as LEGO_SET: The White House (Architecture)", async () => {
      const res = await ProductIdentificationService.resolveProduct("21006");
      expect(res.identifierType).toBe("LEGO_SET");
      expect(res.name).toBe("The White House");
      expect(res.theme).toBe("Architecture");
      expect(res.canonicalIdentifier).toBe("21006");
      expect(res.identificationConfidence).toBeGreaterThanOrEqual(0.9);
    });

    test("Identifies 21036 as LEGO_SET: Arc de Triomphe (Architecture)", async () => {
      const res = await ProductIdentificationService.resolveProduct("21036");
      expect(res.identifierType).toBe("LEGO_SET");
      expect(res.name).toBe("Arc de Triomphe");
      expect(res.theme).toBe("Architecture");
      expect(res.canonicalIdentifier).toBe("21036");
      expect(res.identificationConfidence).toBeGreaterThanOrEqual(0.9);
    });
  });



  describe("4. Valuation Eligibility Gate (Real Completed Sale or No Valuation Evidence)", () => {
    test("Rejects CURRENT_BID, starting bid, or active auctions from valuation", () => {
      const activeBid = {
        price: 50,
        priceType: "CURRENT_BID",
        provenance: "LIVE_SCRAPE",
        seller: "GenuineSeller",
        externalUrl: "https://www.catawiki.com/en/l/123-lego-21006",
      };

      expect(isValuationEligibleEvidence(activeBid)).toBe(false);
    });

    test("Accepts SOLD_PRICE completed sale as valuation eligible", () => {
      const completedSale = {
        price: 36,
        priceType: "SOLD_PRICE",
        provenance: "LIVE_SCRAPE",
        seller: "GenuineSeller",
        externalUrl: "https://www.catawiki.com/en/l/106072545-lego-set-21006-architecture-the-white-house",
      };

      expect(isValuationEligibleEvidence(completedSale)).toBe(true);
    });

    test("PriceEngine strictly requires >= 2 completed sales; 1 sale is INSUFFICIENT", () => {
      const singleSale = [36];
      const metrics = PriceEngineService.calculateMetrics(singleSale, [new Date()], ["SOLD_PRICE"]);
      expect(metrics.confidenceTier).toBe("INSUFFICIENT");
      expect(metrics.confidenceScore).toBe(0);
      expect(metrics.sampleSize).toBe(1);
    });

    test("PriceEngine accurately calculates median for 2 completed sales", () => {
      // 21006 real completed sales: 35 EUR and 36 EUR
      const completedSales = [35, 36];
      const dates = [new Date("2026-08-31"), new Date("2026-08-24")];
      const metrics = PriceEngineService.calculateMetrics(completedSales, dates, ["SOLD_PRICE", "SOLD_PRICE"]);
      expect(metrics.median).toBe(35.5);
      expect(metrics.min).toBe(35);
      expect(metrics.max).toBe(36);
      expect(metrics.sampleSize).toBe(2);
    });
  });


});
