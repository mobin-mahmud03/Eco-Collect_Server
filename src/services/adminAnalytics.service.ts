import { CollectionRequest } from "../models/CollectionRequest.js";
import { Payment } from "../models/Payment.js";
import { mongoDb } from "../config/db.js";

export interface AdminAnalyticsOptions {
  months?: number;
}

/**
 * Executes the 7 Challenge 3 MongoDB aggregation pipelines and computes
 * the 9 Admin Dashboard summary metrics from live database records.
 */
export async function getAdminAnalytics(options: AdminAnalyticsOptions = {}) {
  const userCollection = mongoDb.collection("user");

  let dateMatch: Record<string, unknown> = {};
  let paymentDateMatch: Record<string, unknown> = {};
  if (options.months && options.months > 0) {
    const start = new Date();
    start.setMonth(start.getMonth() - options.months);
    dateMatch = { createdAt: { $gte: start } };
    paymentDateMatch = { paidAt: { $gte: start } };
  }

  const [
    totalCustomers,
    totalOperators,
    totalCollectionRequests,
    pendingRequests,
    scheduledPickups,
    completedRequests,
    wasteTotalsAgg,
    revenueTotalsAgg,
    // MongoDB Aggregation Pipelines (Challenge 3)
    wasteByCategoryPipeline,
    monthlyRequestTrendsPipeline,
    monthlyVerifiedRevenuePipeline,
    recyclableVsNonRecyclablePipeline,
    operatorPerformancePipeline,
    serviceAreaDistributionPipeline,
    recyclingCenterPerformancePipeline,
    customerActivityPipeline,
    // Additional dashboard data
    monthlyWasteCollectionTrends,
    statusDistribution,
    recentRequests,
    recentPayments,
  ] = await Promise.all([
    userCollection.countDocuments({ role: "CUSTOMER" }),
    userCollection.countDocuments({ role: "OPERATOR" }),
    CollectionRequest.countDocuments(dateMatch),
    CollectionRequest.countDocuments({ ...dateMatch, requestStatus: "REQUESTED" }),
    CollectionRequest.countDocuments({ ...dateMatch, requestStatus: "SCHEDULED" }),
    CollectionRequest.countDocuments({ ...dateMatch, requestStatus: "COMPLETED" }),

    // Total collected, recyclable, non-recyclable waste (avoid double counting)
    CollectionRequest.aggregate([
      { $match: dateMatch },
      { $unwind: "$items" },
      {
        $group: {
          _id: null,
          totalWasteCollectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          totalRecyclableWasteKg: {
            $sum: { $ifNull: ["$items.recyclableWeightKg", 0] },
          },
          totalNonRecyclableWasteKg: {
            $sum: { $ifNull: ["$items.nonRecyclableWeightKg", 0] },
          },
        },
      },
    ]),

    // Total verified revenue (PAID payments only, separate from unpaid fees)
    Payment.aggregate([
      { $match: { status: "PAID", ...paymentDateMatch } },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$amount" },
        },
      },
    ]),

    // Pipeline 1: Waste collection quantity by category
    CollectionRequest.aggregate([
      { $match: dateMatch },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.categoryName",
          collectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          recyclableKg: { $sum: { $ifNull: ["$items.recyclableWeightKg", 0] } },
          requestCount: { $sum: 1 },
        },
      },
      { $match: { collectedKg: { $gt: 0 } } },
      {
        $project: {
          _id: 0,
          category: "$_id",
          collectedKg: { $round: ["$collectedKg", 2] },
          recyclableKg: { $round: ["$recyclableKg", 2] },
          requestCount: 1,
        },
      },
      { $sort: { collectedKg: -1 } },
    ]),

    // Pipeline 2: Monthly collection request trends
    CollectionRequest.aggregate([
      { $match: dateMatch },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          totalRequests: { $sum: 1 },
          completedRequests: {
            $sum: { $cond: [{ $eq: ["$requestStatus", "COMPLETED"] }, 1, 0] },
          },
        },
      },
      {
        $project: {
          _id: 0,
          month: "$_id",
          totalRequests: 1,
          completedRequests: 1,
        },
      },
      { $sort: { month: 1 } },
    ]),

    // Pipeline 3: Monthly verified revenue (PAID only)
    Payment.aggregate([
      {
        $match: {
          status: "PAID",
          paidAt: { $exists: true, $ne: null },
          ...paymentDateMatch,
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
          revenue: { $sum: "$amount" },
          transactionCount: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          month: "$_id",
          revenue: { $round: ["$revenue", 2] },
          transactionCount: 1,
        },
      },
      { $sort: { month: 1 } },
    ]),

    // Pipeline 4: Recyclable vs non-recyclable waste totals
    CollectionRequest.aggregate([
      { $match: dateMatch },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.categoryName",
          recyclableKg: { $sum: { $ifNull: ["$items.recyclableWeightKg", 0] } },
          nonRecyclableKg: {
            $sum: { $ifNull: ["$items.nonRecyclableWeightKg", 0] },
          },
        },
      },
      {
        $match: {
          $or: [{ recyclableKg: { $gt: 0 } }, { nonRecyclableKg: { $gt: 0 } }],
        },
      },
      {
        $project: {
          _id: 0,
          category: "$_id",
          recyclableKg: { $round: ["$recyclableKg", 2] },
          nonRecyclableKg: { $round: ["$nonRecyclableKg", 2] },
        },
      },
      { $sort: { recyclableKg: -1 } },
    ]),

    // Pipeline 5: Operator collection performance
    CollectionRequest.aggregate([
      {
        $match: {
          operatorId: { $exists: true, $ne: null },
          ...dateMatch,
        },
      },
      {
        $group: {
          _id: "$operatorId",
          operatorName: { $first: "$operatorSnapshot.name" },
          operatorEmail: { $first: "$operatorSnapshot.email" },
          totalAssigned: { $sum: 1 },
          completedCount: {
            $sum: { $cond: [{ $eq: ["$requestStatus", "COMPLETED"] }, 1, 0] },
          },
          totalCollectedKg: {
            $sum: {
              $reduce: {
                input: "$items",
                initialValue: 0,
                in: { $add: ["$$value", { $ifNull: ["$$this.actualWeightKg", 0] }] },
              },
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          operatorId: "$_id",
          operatorName: { $ifNull: ["$operatorName", "Operator"] },
          operatorEmail: { $ifNull: ["$operatorEmail", ""] },
          totalAssigned: 1,
          completedCount: 1,
          totalCollectedKg: { $round: ["$totalCollectedKg", 2] },
        },
      },
      { $sort: { completedCount: -1, totalCollectedKg: -1 } },
      { $limit: 10 },
    ]),

    // Pipeline 6: Service area request distribution
    CollectionRequest.aggregate([
      { $match: dateMatch },
      {
        $group: {
          _id: {
            areaName: "$pickupInfo.areaName",
            cityOrDistrict: "$pickupInfo.cityOrDistrict",
          },
          requestCount: { $sum: 1 },
          completedCount: {
            $sum: { $cond: [{ $eq: ["$requestStatus", "COMPLETED"] }, 1, 0] },
          },
        },
      },
      {
        $project: {
          _id: 0,
          areaName: "$_id.areaName",
          cityOrDistrict: "$_id.cityOrDistrict",
          requestCount: 1,
          completedCount: 1,
        },
      },
      { $sort: { requestCount: -1 } },
      { $limit: 10 },
    ]),

    // Pipeline 7 (Challenge 3): Recycling center performance
    CollectionRequest.aggregate([
      { $match: dateMatch },
      { $unwind: "$items" },
      {
        $match: {
          "items.processingStatus": "PROCESSED",
          "items.recyclingCenterId": { $exists: true, $ne: null },
        },
      },
      {
        $lookup: {
          from: "recyclingcenters",
          localField: "items.recyclingCenterId",
          foreignField: "_id",
          as: "centerDoc",
        },
      },
      {
        $unwind: {
          path: "$centerDoc",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $group: {
          _id: "$items.recyclingCenterId",
          centerName: {
            $first: {
              $ifNull: ["$centerDoc.name", "$items.recyclingCenterName"],
            },
          },
          processedRecyclableKg: {
            $sum: { $ifNull: ["$items.recyclableWeightKg", 0] },
          },
          processedNonRecyclableKg: {
            $sum: { $ifNull: ["$items.nonRecyclableWeightKg", 0] },
          },
          processedItemCount: { $sum: 1 },
          requestIds: { $addToSet: "$_id" },
        },
      },
      {
        $project: {
          _id: 0,
          centerId: { $toString: "$_id" },
          centerName: { $ifNull: ["$centerName", "Recycling Center"] },
          processedRecyclableKg: { $round: ["$processedRecyclableKg", 2] },
          processedNonRecyclableKg: { $round: ["$processedNonRecyclableKg", 2] },
          processedItemCount: 1,
          collectionCount: { $size: "$requestIds" },
        },
      },
      { $sort: { processedRecyclableKg: -1, collectionCount: -1 } },
      { $limit: 10 },
    ]),

    // Pipeline 8: Customer request and activity statistics
    CollectionRequest.aggregate([
      { $match: dateMatch },
      {
        $group: {
          _id: "$customerId",
          customerName: { $first: "$customerSnapshot.name" },
          customerEmail: { $first: "$customerSnapshot.email" },
          totalRequests: { $sum: 1 },
          completedRequests: {
            $sum: { $cond: [{ $eq: ["$requestStatus", "COMPLETED"] }, 1, 0] },
          },
          totalEstimatedWeightKg: {
            $sum: {
              $reduce: {
                input: "$items",
                initialValue: 0,
                in: { $add: ["$$value", "$this.estimatedWeightKg"] },
              },
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          customerId: "$_id",
          customerName: { $ifNull: ["$customerName", "Customer"] },
          customerEmail: { $ifNull: ["$customerEmail", ""] },
          totalRequests: 1,
          completedRequests: 1,
          totalEstimatedWeightKg: { $round: ["$totalEstimatedWeightKg", 2] },
        },
      },
      { $sort: { totalRequests: -1 } },
      { $limit: 10 },
    ]),

    // Monthly waste collection weight trends
    CollectionRequest.aggregate([
      {
        $match: {
          "collectionInfo.collectedAt": { $exists: true, $ne: null },
          ...dateMatch,
        },
      },
      { $unwind: "$items" },
      {
        $group: {
          _id: {
            $dateToString: { format: "%Y-%m", date: "$collectionInfo.collectedAt" },
          },
          collectedKg: { $sum: { $ifNull: ["$items.actualWeightKg", 0] } },
          recyclableKg: { $sum: { $ifNull: ["$items.recyclableWeightKg", 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          month: "$_id",
          collectedKg: { $round: ["$collectedKg", 2] },
          recyclableKg: { $round: ["$recyclableKg", 2] },
        },
      },
      { $sort: { month: 1 } },
    ]),

    // Request status distribution
    CollectionRequest.aggregate([
      { $match: dateMatch },
      { $group: { _id: "$requestStatus", count: { $sum: 1 } } },
      { $project: { _id: 0, status: "$_id", count: 1 } },
      { $sort: { count: -1 } },
    ]),

    // Recent collection requests
    CollectionRequest.find(dateMatch).sort({ createdAt: -1 }).limit(6).lean(),

    // Recent verified payments
    Payment.find({ status: "PAID", ...paymentDateMatch })
      .sort({ paidAt: -1 })
      .limit(6)
      .lean(),
  ]);

  const wasteSummary = wasteTotalsAgg[0] || {
    totalWasteCollectedKg: 0,
    totalRecyclableWasteKg: 0,
    totalNonRecyclableWasteKg: 0,
  };

  return {
    summary: {
      totalCustomers,
      totalOperators,
      totalCollectionRequests,
      pendingRequests,
      scheduledPickups,
      completedRequests,
      totalWasteCollectedKg: Number(
        (wasteSummary.totalWasteCollectedKg || 0).toFixed(2)
      ),
      totalRecyclableWasteKg: Number(
        (wasteSummary.totalRecyclableWasteKg || 0).toFixed(2)
      ),
      totalNonRecyclableWasteKg: Number(
        (wasteSummary.totalNonRecyclableWasteKg || 0).toFixed(2)
      ),
      totalRevenue: Number((revenueTotalsAgg[0]?.totalRevenue || 0).toFixed(2)),
    },
    charts: {
      monthlyRequestTrends: monthlyRequestTrendsPipeline,
      monthlyWasteTrends: monthlyWasteCollectionTrends,
      wasteByCategory: wasteByCategoryPipeline,
      recyclingPerformance: recyclableVsNonRecyclablePipeline,
      monthlyRevenue: monthlyVerifiedRevenuePipeline,
      recyclingCenterPerformance: recyclingCenterPerformancePipeline,
    },
    pipelines: {
      wasteByCategory: wasteByCategoryPipeline,
      monthlyRequestTrends: monthlyRequestTrendsPipeline,
      monthlyVerifiedRevenue: monthlyVerifiedRevenuePipeline,
      recyclableVsNonRecyclable: recyclableVsNonRecyclablePipeline,
      operatorPerformance: operatorPerformancePipeline,
      serviceAreaDistribution: serviceAreaDistributionPipeline,
      recyclingCenterPerformance: recyclingCenterPerformancePipeline,
      customerActivity: customerActivityPipeline,
    },
    statusDistribution,
    recentRequests,
    recentPayments,
  };
}
